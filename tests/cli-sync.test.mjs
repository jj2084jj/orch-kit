import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  MANIFEST_REL_PATH,
  TX_DIR_REL_PATH,
  TX_JOURNAL_REL_PATH,
  hashFile,
} from "../lib/manifest.mjs";
import { syncKit } from "../lib/sync.mjs";
import { kitRoot, makeTempDir, parseJsonStdout, runCli } from "./helpers.mjs";

function createFakeKit(dir, { version = "1.0.0", skills = {}, ruleContent = "# rule v1\n" } = {}) {
  fs.mkdirSync(path.join(dir, ".agents/orchestration"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".agents/rules"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".agents/skills"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".agents/local-overrides"), { recursive: true });

  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "@jj2084jj/orch-kit", version }, null, 2)
  );
  fs.writeFileSync(
    path.join(dir, ".agents/orchestration/registry.json"),
    JSON.stringify({ version, name: "orch-kit" }, null, 2) + "\n"
  );
  fs.writeFileSync(path.join(dir, ".agents/rules/orchestration-core.md"), ruleContent);
  fs.writeFileSync(path.join(dir, ".agents/local-overrides/README.txt"), "# overrides\n");

  for (const [skillName, content] of Object.entries(skills)) {
    const skillDir = path.join(dir, ".agents/skills", skillName);
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), content);
  }
}

test("init installs kit, writes SHA-256 manifest, and exposes skills in .claude/skills", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  const res = runCli(["init", projectDir, "--json"]);
  assert.equal(res.status, 0, res.stderr);
  const payload = parseJsonStdout(res);
  assert.equal(payload.ok, true);
  assert.equal(payload.command, "init");
  assert.equal(payload.manifest_path, MANIFEST_REL_PATH);
  assert.equal(payload.claude_skills_mode, "per-skill-symlink");

  // Manifest exists and records exact SHA-256 for managed files
  const manifestPath = path.join(projectDir, MANIFEST_REL_PATH);
  assert.ok(fs.existsSync(manifestPath));
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.schemaVersion, 1);

  const pmSkillRel = ".agents/skills/sk-pm/SKILL.md";
  assert.equal(manifest.entries[pmSkillRel].type, "file");
  assert.equal(
    manifest.entries[pmSkillRel].sha256,
    hashFile(path.join(projectDir, pmSkillRel))
  );

  // Per-skill Claude symlink works and resolves SKILL.md
  const claudePmSkill = path.join(projectDir, ".claude/skills/sk-pm/SKILL.md");
  assert.ok(fs.existsSync(claudePmSkill));
  assert.equal(fs.lstatSync(path.join(projectDir, ".claude/skills/sk-pm")).isSymbolicLink(), true);

  // Templates & resolved registry created
  assert.ok(fs.existsSync(path.join(projectDir, "project.config.json")));
  assert.ok(fs.existsSync(path.join(projectDir, "AGENTS.md")));
  assert.ok(fs.existsSync(path.join(projectDir, "CLAUDE.md")));
  assert.ok(fs.existsSync(path.join(projectDir, ".agents/.resolved-registry.json")));
});

test("init and update preserve user-created sk-* skills and custom local-overrides", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  const personalSkillDir = path.join(projectDir, ".agents/skills/sk-personal");
  fs.mkdirSync(personalSkillDir, { recursive: true });
  const personalContent = "---\nname: sk-personal\ndescription: Custom user skill\n---\n# Mine\n";
  fs.writeFileSync(path.join(personalSkillDir, "SKILL.md"), personalContent);

  const overrideDir = path.join(projectDir, ".agents/local-overrides");
  fs.mkdirSync(overrideDir, { recursive: true });
  fs.writeFileSync(path.join(overrideDir, "custom.md"), "# Keep me\n");

  const initRes = runCli(["init", projectDir, "--json"]);
  assert.equal(initRes.status, 0, initRes.stderr);
  const initPayload = parseJsonStdout(initRes);
  assert.ok(initPayload.summary.preserved_untracked.includes(".agents/skills/sk-personal"));
  assert.equal(fs.readFileSync(path.join(personalSkillDir, "SKILL.md"), "utf8"), personalContent);

  // Manifest must NOT claim ownership of sk-personal
  const manifest = JSON.parse(
    fs.readFileSync(path.join(projectDir, MANIFEST_REL_PATH), "utf8")
  );
  assert.equal(manifest.entries[".agents/skills/sk-personal/SKILL.md"], undefined);

  const updateRes = runCli(["update", projectDir, "--json"]);
  assert.equal(updateRes.status, 0, updateRes.stderr);
  assert.equal(fs.readFileSync(path.join(personalSkillDir, "SKILL.md"), "utf8"), personalContent);
  assert.equal(fs.readFileSync(path.join(overrideDir, "custom.md"), "utf8"), "# Keep me\n");
});

test("init adds sk-* skills per-skill when .claude/skills already exists with custom skills", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  const customClaudeSkill = path.join(projectDir, ".claude/skills/my-claude-skill");
  fs.mkdirSync(customClaudeSkill, { recursive: true });
  const customContent = "# Existing Claude skill\n";
  fs.writeFileSync(path.join(customClaudeSkill, "SKILL.md"), customContent);

  const initRes = runCli(["init", projectDir, "--json"]);
  assert.equal(initRes.status, 0, initRes.stderr);
  const payload = parseJsonStdout(initRes);
  assert.equal(payload.ok, true);
  assert.equal(payload.claude_skills_mode, "per-skill-symlink");
  assert.ok(payload.summary.preserved_untracked.includes(".claude/skills/my-claude-skill"));

  // Existing Claude skill preserved AND new sk-* skills installed alongside it
  assert.equal(fs.readFileSync(path.join(customClaudeSkill, "SKILL.md"), "utf8"), customContent);
  assert.ok(fs.existsSync(path.join(projectDir, ".claude/skills/sk-pm/SKILL.md")));
  assert.ok(fs.existsSync(path.join(projectDir, ".claude/skills/sk-setup/SKILL.md")));
});

test("per-skill copy fallback tracks copied files in manifest and stays consistent on update", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  const customClaudeSkill = path.join(projectDir, ".claude/skills/existing-skill");
  fs.mkdirSync(customClaudeSkill, { recursive: true });
  fs.writeFileSync(path.join(customClaudeSkill, "SKILL.md"), "# Existing\n");

  const first = syncKit(projectDir, kitRoot, { claudeLinkStrategy: "copy" });
  assert.equal(first.ok, true);
  assert.equal(first.claudeSkillsMode, "per-skill-copy");

  const copiedPm = path.join(projectDir, ".claude/skills/sk-pm/SKILL.md");
  assert.ok(fs.existsSync(copiedPm));
  assert.equal(fs.lstatSync(path.join(projectDir, ".claude/skills/sk-pm")).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(path.join(customClaudeSkill, "SKILL.md"), "utf8"), "# Existing\n");

  const manifest = JSON.parse(
    fs.readFileSync(path.join(projectDir, MANIFEST_REL_PATH), "utf8")
  );
  assert.equal(manifest.claudeSkillsMode, "per-skill-copy");
  assert.equal(manifest.entries[".claude/skills/sk-pm/SKILL.md"].type, "file");

  // Subsequent auto update preserves per-skill-copy mode with 0 conflicts
  const second = syncKit(projectDir, kitRoot);
  assert.equal(second.ok, true);
  assert.equal(second.claudeSkillsMode, "per-skill-copy");
});

test("legacy pre-manifest migration adopts matching files and preserves legacy dir symlink & user skills", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  // Simulate legacy v1.1 installation (no manifest, directory-level .claude/skills symlink, plus sk-personal)
  fs.cpSync(path.join(kitRoot, ".agents/orchestration"), path.join(projectDir, ".agents/orchestration"), {
    recursive: true,
  });
  fs.cpSync(path.join(kitRoot, ".agents/rules"), path.join(projectDir, ".agents/rules"), {
    recursive: true,
  });
  fs.cpSync(path.join(kitRoot, ".agents/skills"), path.join(projectDir, ".agents/skills"), {
    recursive: true,
  });
  fs.mkdirSync(path.join(projectDir, ".agents/skills/sk-personal"), { recursive: true });
  fs.writeFileSync(path.join(projectDir, ".agents/skills/sk-personal/SKILL.md"), "# Legacy user skill\n");
  fs.mkdirSync(path.join(projectDir, ".claude"), { recursive: true });
  const legacyTarget =
    process.platform === "win32"
      ? path.join(projectDir, ".agents/skills")
      : "../.agents/skills";
  fs.symlinkSync(
    legacyTarget,
    path.join(projectDir, ".claude/skills"),
    process.platform === "win32" ? "junction" : "dir"
  );

  const res = runCli(["update", projectDir, "--json"]);
  assert.equal(res.status, 0, res.stderr);
  const payload = parseJsonStdout(res);
  assert.equal(payload.ok, true);
  assert.equal(payload.claude_skills_mode, "legacy-dir-symlink");
  assert.ok(payload.summary.adopted > 0);

  // Legacy symlink untouched, sk-personal preserved, manifest created
  assert.equal(fs.lstatSync(path.join(projectDir, ".claude/skills")).isSymbolicLink(), true);
  assert.ok(fs.existsSync(path.join(projectDir, ".claude/skills/sk-pm/SKILL.md")));
  assert.equal(
    fs.readFileSync(path.join(projectDir, ".agents/skills/sk-personal/SKILL.md"), "utf8"),
    "# Legacy user skill\n"
  );
  assert.ok(fs.existsSync(path.join(projectDir, MANIFEST_REL_PATH)));
});

test("legacy pre-manifest migration reports conflict and preserves files with differing content", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  // Pre-existing file at a managed path with unknown/custom content and no manifest
  fs.mkdirSync(path.join(projectDir, ".agents/skills/sk-pm"), { recursive: true });
  const customPm = "# Hand-edited sk-pm before manifest existed\n";
  fs.writeFileSync(path.join(projectDir, ".agents/skills/sk-pm/SKILL.md"), customPm);

  const res = runCli(["init", projectDir, "--json"]);
  assert.equal(res.status, 1);
  const payload = parseJsonStdout(res);
  assert.equal(payload.ok, false);
  assert.equal(payload.conflicts.length, 1);
  assert.equal(payload.conflicts[0].path, ".agents/skills/sk-pm/SKILL.md");
  assert.equal(payload.conflicts[0].reason, "unmanaged-collision");

  // File was preserved untouched and no manifest was prematurely written
  assert.equal(
    fs.readFileSync(path.join(projectDir, ".agents/skills/sk-pm/SKILL.md"), "utf8"),
    customPm
  );
  assert.equal(fs.existsSync(path.join(projectDir, MANIFEST_REL_PATH)), false);
});

test("update detects modified managed file conflict and --force overwrites only managed paths", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  assert.equal(runCli(["init", projectDir, "--json"]).status, 0);

  // Add user skills
  fs.mkdirSync(path.join(projectDir, ".agents/skills/sk-personal"), { recursive: true });
  fs.writeFileSync(path.join(projectDir, ".agents/skills/sk-personal/SKILL.md"), "# User sk-personal\n");
  fs.mkdirSync(path.join(projectDir, ".claude/skills/my-claude"), { recursive: true });
  fs.writeFileSync(path.join(projectDir, ".claude/skills/my-claude/SKILL.md"), "# User claude\n");

  // Modify a managed file
  const managedPm = path.join(projectDir, ".agents/skills/sk-pm/SKILL.md");
  const editedContent = "# User modified managed sk-pm\n";
  fs.writeFileSync(managedPm, editedContent);

  // Default update must abort and preserve user's modification
  const conflictRes = runCli(["update", projectDir, "--json"]);
  assert.equal(conflictRes.status, 1);
  const conflictPayload = parseJsonStdout(conflictRes);
  assert.equal(conflictPayload.ok, false);
  assert.equal(conflictPayload.conflicts.length, 1);
  assert.equal(conflictPayload.conflicts[0].path, ".agents/skills/sk-pm/SKILL.md");
  assert.equal(conflictPayload.conflicts[0].reason, "modified-managed");
  assert.equal(fs.readFileSync(managedPm, "utf8"), editedContent);

  // --force overwrites the managed conflict while STILL preserving untracked user skills
  const forceRes = runCli(["update", projectDir, "--force", "--json"]);
  assert.equal(forceRes.status, 0, forceRes.stderr);
  assert.equal(
    fs.readFileSync(managedPm, "utf8"),
    fs.readFileSync(path.join(kitRoot, ".agents/skills/sk-pm/SKILL.md"), "utf8")
  );
  assert.equal(
    fs.readFileSync(path.join(projectDir, ".agents/skills/sk-personal/SKILL.md"), "utf8"),
    "# User sk-personal\n"
  );
  assert.equal(
    fs.readFileSync(path.join(projectDir, ".claude/skills/my-claude/SKILL.md"), "utf8"),
    "# User claude\n"
  );
});

test("update removes only manifest-tracked deprecated skills while preserving user skills and modified removed skills", (t) => {
  const kitV1 = makeTempDir("orch-kit-v1-");
  const kitV2 = makeTempDir("orch-kit-v2-");
  const projectDir = makeTempDir("orch-proj-");
  t.after(() => {
    fs.rmSync(kitV1, { recursive: true, force: true });
    fs.rmSync(kitV2, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
  });

  createFakeKit(kitV1, {
    version: "1.0.0",
    skills: {
      "sk-pm": "# sk-pm v1\n",
      "sk-deprecated": "# sk-deprecated v1\n",
      "sk-edited-deprecated": "# sk-edited-deprecated v1\n",
    },
  });
  createFakeKit(kitV2, {
    version: "2.0.0",
    ruleContent: "# rule v2\n",
    skills: {
      "sk-pm": "# sk-pm v2\n",
    },
  });

  assert.equal(syncKit(projectDir, kitV1).ok, true);

  // Add user's personal sk-* skill and an untracked note inside a deprecated skill directory
  fs.mkdirSync(path.join(projectDir, ".agents/skills/sk-personal"), { recursive: true });
  fs.writeFileSync(path.join(projectDir, ".agents/skills/sk-personal/SKILL.md"), "# Keep forever\n");
  fs.writeFileSync(
    path.join(projectDir, ".agents/skills/sk-deprecated/user-notes.md"),
    "# Untracked user note\n"
  );

  // Modify one of the soon-to-be-removed managed skills
  const editedRemovedPath = path.join(projectDir, ".agents/skills/sk-edited-deprecated/SKILL.md");
  fs.writeFileSync(editedRemovedPath, "# Locally customized before removal\n");

  // First update attempt must report conflict on modified removed skill and preserve everything
  const blocked = syncKit(projectDir, kitV2);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.conflicts.length, 1);
  assert.equal(blocked.conflicts[0].path, ".agents/skills/sk-edited-deprecated/SKILL.md");
  assert.equal(blocked.conflicts[0].reason, "modified-removed-managed");
  assert.ok(fs.existsSync(path.join(projectDir, ".agents/skills/sk-deprecated/SKILL.md")));

  // Once user reverts or removes their custom edit, clean update removes deprecated skills cleanly
  fs.writeFileSync(editedRemovedPath, "# sk-edited-deprecated v1\n");
  const updated = syncKit(projectDir, kitV2);
  assert.equal(updated.ok, true);
  assert.equal(fs.existsSync(path.join(projectDir, ".agents/skills/sk-deprecated/SKILL.md")), false);
  assert.equal(
    fs.readFileSync(path.join(projectDir, ".agents/skills/sk-deprecated/user-notes.md"), "utf8"),
    "# Untracked user note\n"
  );
  assert.equal(fs.existsSync(path.join(projectDir, ".claude/skills/sk-deprecated")), false);
  assert.equal(fs.existsSync(path.join(projectDir, ".agents/skills/sk-edited-deprecated")), false);
  assert.equal(
    fs.readFileSync(path.join(projectDir, ".agents/skills/sk-pm/SKILL.md"), "utf8"),
    "# sk-pm v2\n"
  );
  // Untracked user sk-personal is untouched
  assert.equal(
    fs.readFileSync(path.join(projectDir, ".agents/skills/sk-personal/SKILL.md"), "utf8"),
    "# Keep forever\n"
  );
});

test("mid-update runtime failure rolls back cleanly and re-running update succeeds", (t) => {
  const kitV1 = makeTempDir("orch-kit-v1-");
  const kitV2 = makeTempDir("orch-kit-v2-");
  const projectDir = makeTempDir("orch-proj-");
  t.after(() => {
    fs.rmSync(kitV1, { recursive: true, force: true });
    fs.rmSync(kitV2, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
  });

  createFakeKit(kitV1, {
    version: "1.0.0",
    ruleContent: "# rule v1\n",
    skills: { "sk-pm": "# pm v1\n", "sk-dev": "# dev v1\n" },
  });
  createFakeKit(kitV2, {
    version: "2.0.0",
    ruleContent: "# rule v2\n",
    skills: { "sk-pm": "# pm v2\n", "sk-dev": "# dev v2\n" },
  });

  assert.equal(syncKit(projectDir, kitV1).ok, true);

  // Inject failure after 2 operations
  assert.throws(
    () =>
      syncKit(projectDir, kitV2, {
        _onBeforeApplyOp(_op, idx) {
          if (idx === 2) throw new Error("Simulated disk write failure");
        },
      }),
    /Simulated disk write failure/
  );

  // Automatic rollback restored v1 contents and cleaned up transaction directory
  assert.equal(
    fs.readFileSync(path.join(projectDir, ".agents/rules/orchestration-core.md"), "utf8"),
    "# rule v1\n"
  );
  assert.equal(
    fs.readFileSync(path.join(projectDir, ".agents/skills/sk-pm/SKILL.md"), "utf8"),
    "# pm v1\n"
  );
  assert.equal(fs.existsSync(path.join(projectDir, TX_DIR_REL_PATH)), false);

  // Re-running update succeeds cleanly
  const retry = syncKit(projectDir, kitV2);
  assert.equal(retry.ok, true);
  assert.equal(
    fs.readFileSync(path.join(projectDir, ".agents/rules/orchestration-core.md"), "utf8"),
    "# rule v2\n"
  );
  assert.equal(
    fs.readFileSync(path.join(projectDir, ".agents/skills/sk-dev/SKILL.md"), "utf8"),
    "# dev v2\n"
  );
});

test("hard crash mid-update leaves journal and re-running update recovers without false conflicts", (t) => {
  const kitV1 = makeTempDir("orch-kit-v1-");
  const kitV2 = makeTempDir("orch-kit-v2-");
  const projectDir = makeTempDir("orch-proj-");
  t.after(() => {
    fs.rmSync(kitV1, { recursive: true, force: true });
    fs.rmSync(kitV2, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
  });

  createFakeKit(kitV1, {
    version: "1.0.0",
    ruleContent: "# rule v1\n",
    skills: { "sk-pm": "# pm v1\n", "sk-dev": "# dev v1\n" },
  });
  createFakeKit(kitV2, {
    version: "2.0.0",
    ruleContent: "# rule v2\n",
    skills: { "sk-pm": "# pm v2\n", "sk-dev": "# dev v2\n" },
  });

  assert.equal(syncKit(projectDir, kitV1).ok, true);

  // Simulate SIGKILL mid-update: partial files written, rollback did not run, leftover temp file exists
  assert.throws(
    () =>
      syncKit(projectDir, kitV2, {
        _skipRollbackOnError: true,
        _onBeforeApplyOp(_op, idx) {
          if (idx === 2) throw new Error("Simulated SIGKILL");
        },
      }),
    /Simulated SIGKILL/
  );
  fs.writeFileSync(path.join(projectDir, ".agents/rules/.stale.orch-kit-tmp-999"), "partial");
  assert.ok(fs.existsSync(path.join(projectDir, TX_JOURNAL_REL_PATH)));

  // Re-running update must recover automatically with 0 conflicts
  const recovered = syncKit(projectDir, kitV2);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.recoveredFromTx, true);
  assert.equal(recovered.summary.recovered_from_tx, true);
  assert.equal(fs.existsSync(path.join(projectDir, TX_DIR_REL_PATH)), false);
  assert.equal(
    fs.existsSync(path.join(projectDir, ".agents/rules/.stale.orch-kit-tmp-999")),
    false
  );
  assert.equal(
    fs.readFileSync(path.join(projectDir, ".agents/skills/sk-pm/SKILL.md"), "utf8"),
    "# pm v2\n"
  );
  assert.equal(
    fs.readFileSync(path.join(projectDir, ".agents/skills/sk-dev/SKILL.md"), "utf8"),
    "# dev v2\n"
  );
  const manifest = JSON.parse(
    fs.readFileSync(path.join(projectDir, MANIFEST_REL_PATH), "utf8")
  );
  assert.equal(manifest.kitVersion, "2.0.0");
});

test("dry-run reports planned changes without mutating disk", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  const res = runCli(["init", projectDir, "--dry-run", "--json"]);
  assert.equal(res.status, 0, res.stderr);
  const payload = parseJsonStdout(res);
  assert.equal(payload.ok, true);
  assert.equal(payload.dry_run, true);
  assert.ok(payload.summary.created > 0);
  assert.equal(fs.existsSync(path.join(projectDir, ".agents")), false);
  assert.equal(fs.existsSync(path.join(projectDir, "project.config.json")), false);
});

test("corrupt manifest fails closed without deleting user files", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  assert.equal(runCli(["init", projectDir, "--json"]).status, 0);
  fs.mkdirSync(path.join(projectDir, ".agents/skills/sk-personal"), { recursive: true });
  fs.writeFileSync(path.join(projectDir, ".agents/skills/sk-personal/SKILL.md"), "# Safe\n");
  fs.writeFileSync(path.join(projectDir, MANIFEST_REL_PATH), "{ corrupt json");

  const res = runCli(["update", projectDir, "--json"]);
  assert.equal(res.status, 1);
  const payload = parseJsonStdout(res);
  assert.equal(payload.ok, false);
  assert.match(payload.message, /Failed to parse manifest JSON/);
  assert.equal(
    fs.readFileSync(path.join(projectDir, ".agents/skills/sk-personal/SKILL.md"), "utf8"),
    "# Safe\n"
  );
});


test("nested skill references/deep.md files are manifest-tracked, exposed in .claude/skills, and conflict-protected", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  assert.equal(runCli(["init", projectDir, "--json"]).status, 0);

  const deepRefRel = ".agents/skills/sk-pm/references/deep.md";
  const manifest = JSON.parse(
    fs.readFileSync(path.join(projectDir, MANIFEST_REL_PATH), "utf8")
  );
  assert.equal(manifest.entries[deepRefRel].type, "file");
  assert.equal(
    manifest.entries[deepRefRel].sha256,
    hashFile(path.join(projectDir, deepRefRel))
  );
  assert.ok(fs.existsSync(path.join(projectDir, ".claude/skills/sk-pm/references/deep.md")));

  // Modifying a managed deep reference triggers conflict protection on update
  const deepRefAbs = path.join(projectDir, deepRefRel);
  fs.writeFileSync(deepRefAbs, "# Local custom deep checklist\n");
  const conflictRes = runCli(["update", projectDir, "--json"]);
  assert.equal(conflictRes.status, 1);
  const payload = parseJsonStdout(conflictRes);
  assert.equal(payload.conflicts[0].path, deepRefRel);
  assert.equal(payload.conflicts[0].reason, "modified-managed");

  // Also verify per-skill copy mode mirrors nested references/deep.md
  const copyDir = makeTempDir("orch-copy-ref-");
  t.after(() => fs.rmSync(copyDir, { recursive: true, force: true }));
  const copyRes = syncKit(copyDir, kitRoot, { claudeLinkStrategy: "copy" });
  assert.equal(copyRes.ok, true);
  assert.ok(fs.existsSync(path.join(copyDir, ".claude/skills/sk-security/references/deep.md")));
});
