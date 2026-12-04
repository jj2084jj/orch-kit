import fs from "node:fs";
import path from "node:path";
import { collectConfiguredChecks } from "./gate.mjs";
import {
  MANIFEST_REL_PATH,
  TX_DIR_REL_PATH,
  getInstalledSkills,
  hashFile,
  readManifest,
  readTransactionJournal,
  resolveSafeTargetPath,
} from "./manifest.mjs";
import { listKitSkillNames } from "./sync.mjs";

function symlinkTargetsMatch(linkAbsPath, currentRawTarget, expectedRawTarget) {
  if (currentRawTarget === expectedRawTarget) return true;
  const dir = path.dirname(linkAbsPath);
  return (
    path.resolve(dir, currentRawTarget) === path.resolve(dir, expectedRawTarget)
  );
}

function parseSkillDescription(skillMdPath) {
  if (!fs.existsSync(skillMdPath)) return "";
  const content = fs.readFileSync(skillMdPath, "utf8");
  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) return "";
  const fm = fmMatch[1];
  const blockMatch = fm.match(/^description:\s*>-\s*\r?\n((?:[ \t]+.+\r?\n?)+)/m);
  if (blockMatch) {
    return blockMatch[1]
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .join(" ");
  }
  const inlineMatch = fm.match(/^description:\s*(.+)$/m);
  return inlineMatch ? inlineMatch[1].trim().replace(/^["']|["']$/g, "") : "";
}

export function listAvailableSkills(targetDir, kitRoot) {
  const regPath = path.join(kitRoot, ".agents/orchestration/registry.json");
  const registry = fs.existsSync(regPath)
    ? JSON.parse(fs.readFileSync(regPath, "utf8"))
    : {};
  const userInvoked = new Set(registry.skill_taxonomy?.user_invoked || []);
  const weights = registry.skill_weights || {};

  let manifest = null;
  try {
    manifest = readManifest(targetDir);
  } catch {
    manifest = null;
  }

  const installedSet = new Set(getInstalledSkills(manifest));

  const skillNames = listKitSkillNames(kitRoot);
  const skills = skillNames.map((name) => {
    const w = weights[name] || {};
    const skillMdPath = path.join(kitRoot, ".agents/skills", name, "SKILL.md");
    return {
      name,
      category: userInvoked.has(name) ? "user-invoked" : "model-invoked",
      default_weight: w.default || "standard",
      model_tiers: w.model_tiers || null,
      has_deep_reference: Boolean(w.deep_reference),
      installed: installedSet.has(name),
      description: parseSkillDescription(skillMdPath),
    };
  });

  return {
    ok: true,
    command: "list",
    target: path.resolve(targetDir),
    total_available: skills.length,
    installed_count: skills.filter((s) => s.installed).length,
    skills,
    message: `Listed ${skills.length} available skill(s) (${skills.filter((s) => s.installed).length} installed)`,
  };
}

export function runDoctor(targetDir, kitRoot, options = {}) {
  const { strict = false } = options;
  const root = path.resolve(targetDir);
  const pkg = JSON.parse(fs.readFileSync(path.join(kitRoot, "package.json"), "utf8"));
  const checks = [];

  function addCheck(id, status, message, details = null, fixHint = null) {
    const item = { id, status, message };
    if (details !== null && details !== undefined) item.details = details;
    if (fixHint) item.fix_hint = fixHint;
    checks.push(item);
  }

  // 1. Target directory existence
  if (!fs.existsSync(root)) {
    return {
      ok: false,
      command: "doctor",
      target: root,
      checks: [
        {
          id: "target_dir",
          status: "fail",
          message: `Target directory does not exist: ${root}`,
        },
      ],
      summary: { pass: 0, warn: 0, fail: 1 },
      message: `Doctor found 1 failure(s) in ${root}`,
    };
  }

  // 2. Pending interrupted transaction check
  const journal = readTransactionJournal(root);
  if (journal) {
    addCheck(
      "transaction_state",
      "fail",
      `Interrupted update transaction detected (${TX_DIR_REL_PATH}).`,
      { corrupt: Boolean(journal.corrupt) },
      "Run `npx @jj2084jj/orch-kit update` to recover cleanly."
    );
  } else {
    addCheck("transaction_state", "pass", "No interrupted update transactions.");
  }

  // 3. Manifest presence, validity & version drift
  let manifest = null;
  let manifestError = null;
  try {
    manifest = readManifest(root);
  } catch (err) {
    manifestError = err.message;
  }

  if (manifestError) {
    addCheck(
      "manifest",
      "fail",
      `Corrupt or invalid manifest: ${manifestError}`,
      null,
      "Inspect or repair .agents/.orch-kit-manifest.json before running updates."
    );
  } else if (!manifest) {
    addCheck(
      "manifest",
      "fail",
      `orch-kit is not initialized (${MANIFEST_REL_PATH} not found).`,
      null,
      "Run `npx @jj2084jj/orch-kit init` or `npx @jj2084jj/orch-kit add <skills...>`."
    );
  } else {
    const installedSkills = getInstalledSkills(manifest);

    if (manifest.kitVersion !== pkg.version) {
      addCheck(
        "manifest",
        "warn",
        `Manifest version (${manifest.kitVersion}) differs from CLI version (${pkg.version}).`,
        {
          installed_version: manifest.kitVersion,
          cli_version: pkg.version,
          installed_skills: installedSkills,
        },
        "Run `npx @jj2084jj/orch-kit update --dry-run` to preview updates."
      );
    } else {
      addCheck(
        "manifest",
        "pass",
        `Manifest valid (v${manifest.kitVersion}, ${installedSkills.length} skill(s) installed, mode: ${manifest.claudeSkillsMode}).`,
        {
          installed_version: manifest.kitVersion,
          installed_skills: installedSkills,
          claude_skills_mode: manifest.claudeSkillsMode,
        }
      );
    }

    // 4. Managed file integrity check
    const missingManaged = [];
    const modifiedManaged = [];
    for (const [relPath, entry] of Object.entries(manifest.entries)) {
      const absPath = resolveSafeTargetPath(root, relPath);
      let st = null;
      try {
        st = fs.lstatSync(absPath);
      } catch {
        st = null;
      }
      if (!st) {
        missingManaged.push(relPath);
        continue;
      }
      if (entry.type === "file") {
        if (!st.isFile() || hashFile(absPath) !== entry.sha256) {
          modifiedManaged.push(relPath);
        }
      } else if (entry.type === "symlink") {
        if (
          !st.isSymbolicLink() ||
          !symlinkTargetsMatch(absPath, fs.readlinkSync(absPath), entry.target)
        ) {
          modifiedManaged.push(relPath);
        }
      }
    }

    if (missingManaged.length > 0) {
      addCheck(
        "managed_integrity",
        "fail",
        `${missingManaged.length} managed file(s) missing on disk.`,
        { missing: missingManaged, modified: modifiedManaged },
        "Run `npx @jj2084jj/orch-kit update` to restore missing managed files."
      );
    } else if (modifiedManaged.length > 0) {
      addCheck(
        "managed_integrity",
        "warn",
        `${modifiedManaged.length} managed file(s) have local edits (will trigger conflict protection on update).`,
        { modified: modifiedManaged },
        "Move project customizations into .agents/local-overrides/ or pass --force when updating."
      );
    } else {
      addCheck(
        "managed_integrity",
        "pass",
        `All ${Object.keys(manifest.entries).length} managed entries match manifest hashes.`
      );
    }

    // 5. Claude skills resolution check
    const brokenClaudeSkills = [];
    for (const skillName of installedSkills) {
      const claudeSkillMd = path.join(root, ".claude/skills", skillName, "SKILL.md");
      if (!fs.existsSync(claudeSkillMd)) {
        brokenClaudeSkills.push(skillName);
      }
    }
    if (brokenClaudeSkills.length > 0) {
      addCheck(
        "claude_skills",
        "fail",
        `Claude skill path missing or broken for: ${brokenClaudeSkills.join(", ")}`,
        { broken: brokenClaudeSkills },
        "Run `npx @jj2084jj/orch-kit update` to repair .claude/skills links."
      );
    } else {
      addCheck(
        "claude_skills",
        "pass",
        `All ${installedSkills.length} installed skill(s) resolve cleanly under .claude/skills/.`
      );
    }

    // 6. Untracked custom skills & local-overrides visibility
    const availableSet = new Set(installedSkills);
    const customSkills = [];
    const agentsSkillsDir = path.join(root, ".agents/skills");
    if (fs.existsSync(agentsSkillsDir)) {
      for (const e of fs.readdirSync(agentsSkillsDir, { withFileTypes: true })) {
        if (!availableSet.has(e.name)) customSkills.push(`.agents/skills/${e.name}`);
      }
    }
    const overridesExists = fs.existsSync(path.join(root, ".agents/local-overrides"));
    addCheck(
      "customizations",
      "pass",
      `Local overrides ${overridesExists ? "present" : "not created"}; ${customSkills.length} custom untracked skill(s) preserved.`,
      { local_overrides: overridesExists, custom_skills: customSkills.sort() }
    );
  }

  // 7. project.config.json & configured checks
  const cfgPath = path.join(root, "project.config.json");
  if (!fs.existsSync(cfgPath)) {
    addCheck(
      "project_config",
      "warn",
      "project.config.json not found.",
      null,
      "Run `npx @jj2084jj/orch-kit init` or create project.config.json to enable `orch-kit gate`."
    );
  } else {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      const configured = collectConfiguredChecks(cfg);
      const required = Array.isArray(cfg.gate?.requiredChecks) ? cfg.gate.requiredChecks : [];
      const missingReq = required.filter((id) => !configured.has(id));

      if (configured.size === 0) {
        addCheck(
          "project_config",
          "warn",
          "project.config.json defines 0 verification checks (gate will fail closed).",
          { configured_checks: [] },
          "Define checks under 'checks' or 'stack.*' in project.config.json (or run /sk-setup)."
        );
      } else if (missingReq.length > 0) {
        addCheck(
          "project_config",
          "fail",
          `project.config.json gate.requiredChecks references undefined check(s): ${missingReq.join(", ")}`,
          { missing_required: missingReq, configured_checks: [...configured.keys()] },
          "Define all requiredChecks under 'checks' in project.config.json."
        );
      } else {
        addCheck(
          "project_config",
          "pass",
          `project.config.json valid (${configured.size} check(s) configured, ${required.length} required).`,
          { configured_checks: [...configured.keys()], required_checks: required }
        );
      }
    } catch (err) {
      addCheck(
        "project_config",
        "fail",
        `Failed to parse project.config.json: ${err.message}`,
        null,
        "Fix JSON syntax errors in project.config.json."
      );
    }

    // 8. Resolved registry check
    const resolvedRegPath = path.join(root, ".agents/.resolved-registry.json");
    if (!fs.existsSync(resolvedRegPath)) {
      addCheck(
        "resolved_registry",
        "warn",
        ".agents/.resolved-registry.json has not been generated yet.",
        null,
        "Run `npx @jj2084jj/orch-kit update` to resolve project.config.json variables."
      );
    } else {
      addCheck("resolved_registry", "pass", ".agents/.resolved-registry.json is present.");
    }
  }

  const passCount = checks.filter((c) => c.status === "pass").length;
  const warnCount = checks.filter((c) => c.status === "warn").length;
  const failCount = checks.filter((c) => c.status === "fail").length;
  const ok = failCount === 0 && (!strict || warnCount === 0);

  return {
    ok,
    command: "doctor",
    target: root,
    checks,
    summary: { pass: passCount, warn: warnCount, fail: failCount },
    message: ok
      ? `Doctor passed (${passCount} pass, ${warnCount} warn, ${failCount} fail)`
      : `Doctor found issues (${passCount} pass, ${warnCount} warn, ${failCount} fail)`,
  };
}
