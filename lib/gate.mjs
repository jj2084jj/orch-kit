import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, execSync } from "node:child_process";
import { atomicWriteJson, hashBuffer, parseCsvList, toPosixPath } from "./manifest.mjs";
import { prepareWritableBuildDir } from "./workspace.mjs";

const POLICY_SCHEMA_VERSION = 1;
const EVIDENCE_SCHEMA_VERSION = 1;
const DEFAULT_SIGN_KEY_ENV = "ORCH_KIT_SIGNING_KEY";

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function computeEvidenceHmac(evidenceObj, secretKey) {
  const { signature: _ignored, ...unsigned } = evidenceObj;
  return crypto
    .createHmac("sha256", secretKey)
    .update(canonicalJson(unsigned), "utf8")
    .digest("hex");
}

function verifyEvidenceSignature(evidenceObj, secretKey) {
  const sig = evidenceObj?.signature;
  if (!sig || typeof sig !== "object") {
    return { valid: false, reason: "missing_signature" };
  }
  if (sig.algorithm !== "hmac-sha256") {
    return { valid: false, reason: `unsupported_algorithm:${String(sig.algorithm)}` };
  }
  if (typeof sig.digest !== "string" || !/^[a-f0-9]{64}$/i.test(sig.digest)) {
    return { valid: false, reason: "malformed_digest" };
  }
  const expectedHex = computeEvidenceHmac(evidenceObj, secretKey);
  const a = Buffer.from(sig.digest.toLowerCase(), "hex");
  const b = Buffer.from(expectedHex, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: "digest_mismatch" };
  }
  return { valid: true };
}

function readGitHeadFallback(dir) {
  const gitEntry = path.join(dir, ".git");
  if (!fs.existsSync(gitEntry)) {
    return { sha: null, branch: null, dirty: null, source: "none" };
  }

  let gitDir = gitEntry;
  try {
    const st = fs.lstatSync(gitEntry);
    if (st.isFile()) {
      const text = fs.readFileSync(gitEntry, "utf8").trim();
      const match = text.match(/^gitdir:\s*(.+)$/i);
      if (!match) return { sha: null, branch: null, dirty: null, source: "none" };
      gitDir = path.resolve(dir, match[1].trim());
    }
    const headPath = path.join(gitDir, "HEAD");
    if (!fs.existsSync(headPath)) {
      return { sha: null, branch: null, dirty: null, source: "none" };
    }
    const headContent = fs.readFileSync(headPath, "utf8").trim();
    if (!headContent.startsWith("ref:")) {
      return {
        sha: /^[0-9a-f]{7,40}$/i.test(headContent) ? headContent : null,
        branch: "HEAD",
        dirty: null,
        source: "dotgit-fallback",
      };
    }

    const refName = headContent.replace(/^ref:\s*/, "").trim();
    const branch = refName.replace(/^refs\/heads\//, "");
    const looseRefPath = path.join(gitDir, refName);
    if (fs.existsSync(looseRefPath)) {
      const sha = fs.readFileSync(looseRefPath, "utf8").trim();
      return { sha, branch, dirty: null, source: "dotgit-fallback" };
    }

    const packedRefsPath = path.join(gitDir, "packed-refs");
    if (fs.existsSync(packedRefsPath)) {
      for (const line of fs.readFileSync(packedRefsPath, "utf8").split(/\r?\n/)) {
        if (!line || line.startsWith("#") || line.startsWith("^")) continue;
        const [sha, ref] = line.trim().split(/\s+/);
        if (ref === refName && sha) {
          return { sha, branch, dirty: null, source: "dotgit-fallback" };
        }
      }
    }
    return { sha: null, branch, dirty: null, source: "dotgit-fallback" };
  } catch {
    return { sha: null, branch: null, dirty: null, source: "none" };
  }
}

export function getGitContext(dir) {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    let branch = null;
    try {
      branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    } catch {
      branch = null;
    }
    let dirty = null;
    try {
      const status = execFileSync("git", ["status", "--porcelain"], {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      dirty = status.trim().length > 0;
    } catch {
      dirty = null;
    }
    return { sha, branch, dirty, source: "git" };
  } catch {
    return readGitHeadFallback(dir);
  }
}

export function getWorktreeChangedFiles(dir) {
  try {
    const out = execFileSync("git", ["status", "--porcelain=v1", "-z", "-uall"], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const files = [];
    const tokens = out.split("\0");
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (!token || token.length < 4) continue;
      const xy = token.slice(0, 2);
      const entry = token.slice(3);
      if (entry) files.push(toPosixPath(entry).normalize("NFC"));
      // In porcelain -z mode, rename/copy entries are followed by a NUL-separated orig_path token
      if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") {
        const orig = tokens[i + 1];
        if (orig) {
          files.push(toPosixPath(orig).normalize("NFC"));
          i++;
        }
      }
    }
    return { available: true, files: [...new Set(files)].sort() };
  } catch (err) {
    return { available: false, files: [], error: err?.message || "git status failed" };
  }
}

function verifyGitCommitRef(dir, ref) {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
      cwd: dir,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return { ok: true };
  } catch {
    return { ok: false, error: `Git ref '${ref}' does not resolve to a valid commit.` };
  }
}

export function resolveDefaultBaseRef(dir) {
  try {
    const currentBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    const candidates = ["origin/main", "main", "origin/master", "master"];
    for (const ref of candidates) {
      if (ref === currentBranch) continue;
      if (verifyGitCommitRef(dir, ref).ok) {
        return ref;
      }
    }
  } catch {
    // not a git repo or git unavailable
  }
  return null;
}

export function getChangedFilesAgainstBase(dir, baseRef, headRef = null) {
  if (!baseRef) return { available: false, files: [], error: "No base ref specified." };
  const targetRef = headRef || "HEAD";
  const baseCheck = verifyGitCommitRef(dir, baseRef);
  if (!baseCheck.ok) {
    return { available: false, files: [], error: baseCheck.error };
  }
  const headCheck = verifyGitCommitRef(dir, targetRef);
  if (!headCheck.ok) {
    return { available: false, files: [], error: headCheck.error };
  }

  const rangeSpecs = [`${baseRef}...${targetRef}`, `${baseRef}..${targetRef}`];
  let lastError = null;
  for (const spec of rangeSpecs) {
    try {
      const out = execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", spec], {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      const files = out
        .split("\0")
        .filter(Boolean)
        .map((p) => toPosixPath(p).normalize("NFC"));
      return { available: true, files: [...new Set(files)].sort() };
    } catch (err) {
      lastError = err?.message || `git diff failed for ${spec}`;
    }
  }
  return {
    available: false,
    files: [],
    error: lastError || `Failed to diff '${baseRef}' against '${targetRef}'.`,
  };
}

export function loadGatePolicy(policyPath) {
  const full = path.resolve(policyPath);
  if (!fs.existsSync(full)) {
    throw new Error(`Gate policy file not found: ${full}`);
  }
  const rawBuf = fs.readFileSync(full);
  let parsed;
  try {
    parsed = JSON.parse(rawBuf.toString("utf8"));
  } catch (err) {
    throw new Error(`Failed to parse gate policy JSON (${full}): ${err.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid gate policy (${full}): expected a JSON object.`);
  }
  if (parsed.schemaVersion !== POLICY_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported gate policy schemaVersion (${full}): ${String(parsed.schemaVersion)}`
    );
  }
  if (!Array.isArray(parsed.requiredChecks)) {
    throw new Error(`Invalid gate policy (${full}): requiredChecks must be an array of check IDs.`);
  }
  const requiredChecks = [];
  for (const id of parsed.requiredChecks) {
    if (typeof id !== "string" || !id.trim()) {
      throw new Error(`Invalid gate policy (${full}): every requiredChecks entry must be a non-empty string.`);
    }
    requiredChecks.push(id.trim());
  }

  const pinnedCommands = {};
  if (parsed.pinnedCommands !== undefined) {
    if (!parsed.pinnedCommands || typeof parsed.pinnedCommands !== "object" || Array.isArray(parsed.pinnedCommands)) {
      throw new Error(`Invalid gate policy (${full}): pinnedCommands must be an object.`);
    }
    for (const [id, spec] of Object.entries(parsed.pinnedCommands)) {
      if (typeof spec === "string" && spec.trim()) {
        pinnedCommands[id] = { command: spec.trim(), dir: null };
      } else if (spec && typeof spec === "object" && typeof spec.command === "string" && spec.command.trim()) {
        pinnedCommands[id] = {
          command: spec.command.trim(),
          dir: spec.dir ? toPosixPath(String(spec.dir)) : null,
        };
      } else {
        throw new Error(`Invalid pinnedCommands entry in gate policy (${id}).`);
      }
    }
  }

  const protectedPolicyPaths = Array.isArray(parsed.protectedPolicyPaths)
    ? parsed.protectedPolicyPaths.map((p) => toPosixPath(String(p).trim())).filter(Boolean)
    : [];

  return {
    path: full,
    sha256: hashBuffer(rawBuf),
    requiredChecks: [...new Set(requiredChecks)],
    pinnedCommands,
    protectedPolicyPaths: [...new Set(protectedPolicyPaths)],
  };
}

/**
 * Collects check definitions from project.config.json:
 * - Explicit `checks` object: { "<id>": "cmd" | { dir?, command } }
 * - Legacy `stack.<name>.checkCommand|testCommand|lintCommand` mapped to `<name>:check|test|lint`
 */
export function collectConfiguredChecks(cfg) {
  const checks = new Map();

  const stacks = cfg.stack && typeof cfg.stack === "object" ? cfg.stack : {};
  const legacyKeyMap = [
    ["checkCommand", "check"],
    ["testCommand", "test"],
    ["lintCommand", "lint"],
  ];

  for (const [stackName, conf] of Object.entries(stacks)) {
    if (!conf || typeof conf !== "object") continue;
    const dir = conf.dir ? toPosixPath(String(conf.dir)) : ".";
    for (const [prop, suffix] of legacyKeyMap) {
      const cmd = conf[prop];
      if (typeof cmd === "string" && cmd.trim()) {
        const id = `${stackName}:${suffix}`;
        checks.set(id, {
          id,
          command: cmd.trim(),
          dir,
          source: `stack.${stackName}.${prop}`,
        });
      }
    }
  }

  const explicit = cfg.checks && typeof cfg.checks === "object" ? cfg.checks : {};
  for (const [id, spec] of Object.entries(explicit)) {
    if (!spec) continue;
    if (typeof spec === "string" && spec.trim()) {
      checks.set(id, {
        id,
        command: spec.trim(),
        dir: ".",
        source: `checks.${id}`,
      });
    } else if (typeof spec === "object" && typeof spec.command === "string" && spec.command.trim()) {
      checks.set(id, {
        id,
        command: spec.command.trim(),
        dir: spec.dir ? toPosixPath(String(spec.dir)) : ".",
        source: `checks.${id}`,
      });
    }
  }

  return checks;
}

function normalizeDir(dir) {
  if (!dir || dir === "." || dir === "./") return ".";
  return toPosixPath(path.posix.normalize(dir));
}

function buildEffectivePolicy(cfg, options) {
  let filePolicy = null;
  if (options.policyPath) {
    filePolicy = loadGatePolicy(options.policyPath);
  }

  const configRequired = Array.isArray(cfg?.gate?.requiredChecks)
    ? parseCsvList(cfg.gate.requiredChecks)
    : [];
  const cliRequired = parseCsvList(options.requireChecks);
  const fileRequired = filePolicy ? filePolicy.requiredChecks : [];

  const requiredChecks = [...new Set([...fileRequired, ...cliRequired, ...configRequired])];
  const pinnedCommands = filePolicy ? filePolicy.pinnedCommands : {};
  const protectedPolicyPaths = filePolicy ? filePolicy.protectedPolicyPaths : [];

  let source = "none";
  if (filePolicy && cliRequired.length > 0) source = "policy-file+cli";
  else if (filePolicy) source = "policy-file";
  else if (cliRequired.length > 0) source = "cli";
  else if (configRequired.length > 0) source = "project-config";

  return {
    source,
    path: filePolicy ? filePolicy.path : null,
    sha256: filePolicy ? filePolicy.sha256 : null,
    requiredChecks,
    pinnedCommands,
    protectedPolicyPaths,
  };
}

export function executeGate(targetDir, options = {}) {
  const {
    policyPath = null,
    requireChecks = [],
    selectedChecks = [],
    evidencePath = null,
    baseRef = null,
    headRef = null,
    commitOverride = null,
    isolated = false,
    workdir = null,
    keepWorkdir = false,
    symlinkNodeModules = true,
    signKeyEnv = null,
    jsonMode = false,
    onCheckStart = null,
  } = options;

  let signingKey = null;
  if (signKeyEnv) {
    const val = process.env[signKeyEnv];
    if (!val || !String(val).trim()) {
      return {
        ok: false,
        command: "gate",
        message: `Signing key environment variable '${signKeyEnv}' is not set or empty.`,
        fix_hint: `Export ${signKeyEnv} in the CI/supervisor environment before signing evidence.`,
      };
    }
    signingKey = String(val);
  }

  const sourceDir = path.resolve(targetDir);
  const cfgPath = path.join(sourceDir, "project.config.json");
  if (!fs.existsSync(cfgPath)) {
    return {
      ok: false,
      command: "gate",
      message: `project.config.json not found: ${cfgPath}`,
      fix_hint: "Run `npx @jj2084jj/orch-kit init` first.",
    };
  }

  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      command: "gate",
      message: `Failed to parse project.config.json: ${err.message}`,
      fix_hint: "Fix JSON syntax errors in project.config.json.",
    };
  }

  let policy;
  try {
    policy = buildEffectivePolicy(cfg, { policyPath, requireChecks });
  } catch (err) {
    return {
      ok: false,
      command: "gate",
      message: err.message,
      fix_hint: "Verify the --policy file path and schema (schemaVersion: 1, requiredChecks: string[]).",
    };
  }

  if (headRef && !baseRef) {
    return {
      ok: false,
      command: "gate",
      message: "--head-ref requires --base-ref.",
      fix_hint: "Pass both --base-ref <ref> and --head-ref <ref>.",
    };
  }

  const git = getGitContext(sourceDir);
  if (commitOverride) {
    git.sha = commitOverride;
  }

  const committedDiff = baseRef
    ? getChangedFilesAgainstBase(sourceDir, baseRef, headRef)
    : { available: false, files: [] };
  if (baseRef && !committedDiff.available) {
    return {
      ok: false,
      command: "gate",
      base_ref: baseRef,
      head_ref: headRef,
      message: `Failed to inspect git diff for explicit --base-ref '${baseRef}': ${committedDiff.error || "invalid git ref"}`,
      fix_hint: "Verify the --base-ref / --head-ref values exist in this repository (fetch base branch with fetch-depth: 0).",
    };
  }

  const useIsolatedBuild = Boolean(isolated || workdir);
  let buildPrep = null;
  if (useIsolatedBuild) {
    try {
      buildPrep = prepareWritableBuildDir(sourceDir, { workdir, symlinkNodeModules });
    } catch (err) {
      return {
        ok: false,
        command: "gate",
        message: `Failed to prepare isolated build directory: ${err.message}`,
        fix_hint: "Pass a new or empty writable --workdir path separate from the source workspace, or use --isolated.",
      };
    }
  }

  const execRoot = buildPrep ? buildPrep.buildDir : sourceDir;
  const configuredChecks = collectConfiguredChecks(cfg);
  const selectedList = parseCsvList(selectedChecks);

  // Determine which checks to run
  const checkIdsToRun =
    selectedList.length > 0 ? selectedList : [...configuredChecks.keys()];

  const worktreeDiff = headRef ? { available: false, files: [] } : getWorktreeChangedFiles(sourceDir);
  const allDiffFiles = [...new Set([...committedDiff.files, ...worktreeDiff.files])];
  const policyChangedFiles =
    committedDiff.available || worktreeDiff.available
      ? allDiffFiles.filter((f) => policy.protectedPolicyPaths.includes(f))
      : [];

  const checkResults = {};
  const executed = [];
  const failedChecks = [];
  const missingRequiredChecks = [];
  const policyMismatches = [];

  // Check for undefined explicitly requested checks (--check)
  const undefinedSelected = selectedList.filter((id) => !configuredChecks.has(id));

  // Verify required checks exist and match pinned commands (when not running a partial --check subset)
  const enforceAllRequiredNow = selectedList.length === 0;

  if (enforceAllRequiredNow) {
    for (const reqId of policy.requiredChecks) {
      if (!configuredChecks.has(reqId)) {
        missingRequiredChecks.push(reqId);
      }
    }
  }

  try {
    for (const id of checkIdsToRun) {
      const spec = configuredChecks.get(id);
      if (!spec) continue;

      // Validate against pinnedCommands before executing
      const pinned = policy.pinnedCommands[id];
      if (pinned) {
        const cmdMismatch = spec.command !== pinned.command;
        const dirMismatch =
          pinned.dir !== null && normalizeDir(spec.dir) !== normalizeDir(pinned.dir);
        if (cmdMismatch || dirMismatch) {
          policyMismatches.push({
            id,
            expected: pinned,
            actual: { command: spec.command, dir: normalizeDir(spec.dir) },
          });
          checkResults[id] = {
            id,
            command: spec.command,
            cwd: normalizeDir(spec.dir),
            source: spec.source,
            status: "policy_mismatch",
            exitCode: 1,
            durationMs: 0,
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
          };
          failedChecks.push({ id, command: spec.command, reason: "policy_mismatch" });
          continue;
        }
      }

      const cwdAbs = spec.dir && spec.dir !== "." ? path.join(execRoot, spec.dir) : execRoot;
      if (!fs.existsSync(cwdAbs)) {
        const now = new Date().toISOString();
        checkResults[id] = {
          id,
          command: spec.command,
          cwd: normalizeDir(spec.dir),
          source: spec.source,
          status: "missing_dir",
          exitCode: 1,
          durationMs: 0,
          startedAt: now,
          finishedAt: now,
        };
        failedChecks.push({ id, command: spec.command, reason: "missing_dir", missing_dir: cwdAbs });
        continue;
      }

      if (typeof onCheckStart === "function") {
        onCheckStart({ id, command: spec.command, cwd: cwdAbs, isolated: useIsolatedBuild });
      }

      const startedAt = new Date().toISOString();
      const t0 = Date.now();
      const childEnv = { ...process.env };
      // Never expose signing secrets to untrusted check child processes
      delete childEnv[DEFAULT_SIGN_KEY_ENV];
      if (signKeyEnv) delete childEnv[signKeyEnv];
      if (useIsolatedBuild) {
        childEnv.ORCH_KIT_ISOLATED_BUILD = "1";
        childEnv.ORCH_KIT_SOURCE_DIR = sourceDir;
        childEnv.ORCH_KIT_BUILD_WORKDIR = execRoot;
      }
      try {
        execSync(spec.command, {
          cwd: cwdAbs,
          stdio: jsonMode ? "pipe" : "inherit",
          env: childEnv,
        });
        const durationMs = Date.now() - t0;
        const finishedAt = new Date().toISOString();
        checkResults[id] = {
          id,
          command: spec.command,
          cwd: normalizeDir(spec.dir),
          source: spec.source,
          status: "pass",
          exitCode: 0,
          durationMs,
          startedAt,
          finishedAt,
        };
        executed.push({ id, command: spec.command, cwd: normalizeDir(spec.dir), status: "pass" });
      } catch (err) {
        const durationMs = Date.now() - t0;
        const finishedAt = new Date().toISOString();
        const exitCode = typeof err?.status === "number" ? err.status : 1;
        checkResults[id] = {
          id,
          command: spec.command,
          cwd: normalizeDir(spec.dir),
          source: spec.source,
          status: "fail",
          exitCode,
          durationMs,
          startedAt,
          finishedAt,
        };
        executed.push({ id, command: spec.command, cwd: normalizeDir(spec.dir), status: "fail" });
        failedChecks.push({ id, command: spec.command, cwd: cwdAbs, exitCode, reason: "command_failed" });
      }
    }

    const retainedWorkdir =
      buildPrep && (!buildPrep.isTemp || keepWorkdir) ? buildPrep.buildDir : null;

    const zeroExecuted = executed.length === 0 && failedChecks.length === 0;
    const ok =
      !zeroExecuted &&
      undefinedSelected.length === 0 &&
      missingRequiredChecks.length === 0 &&
      policyMismatches.length === 0 &&
      failedChecks.length === 0;

    const evidence = {
      schemaVersion: EVIDENCE_SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      commit: git,
      executionEnvironment: {
        isolated: useIsolatedBuild,
        sourceDir,
        buildWorkdir: retainedWorkdir,
        skippedHeavyDirs: buildPrep ? buildPrep.skippedHeavyDirs : [],
        nodeModulesLinked: buildPrep ? buildPrep.nodeModulesLinked : false,
      },
      policy: {
        source: policy.source,
        path: policy.path,
        sha256: policy.sha256,
        requiredChecks: policy.requiredChecks,
        protectedPolicyPaths: policy.protectedPolicyPaths,
      },
      partialRun: selectedList.length > 0,
      checks: checkResults,
      missingRequiredChecks,
      policyMismatches,
      failedChecks: failedChecks.map((f) => ({ id: f.id, reason: f.reason, exitCode: f.exitCode ?? 1 })),
      policyChangedFiles,
      ok,
    };

    if (signingKey) {
      evidence.signature = {
        algorithm: "hmac-sha256",
        keyId: `env:${signKeyEnv}`,
        digest: computeEvidenceHmac(evidence, signingKey),
      };
    }

    let resolvedEvidencePath = null;
    if (evidencePath) {
      resolvedEvidencePath = path.resolve(sourceDir, evidencePath);
      atomicWriteJson(resolvedEvidencePath, evidence);
    }

    const envMeta = {
      isolated: useIsolatedBuild,
      signed: Boolean(signingKey),
      ...(buildPrep ? { skipped_heavy_dirs: buildPrep.skippedHeavyDirs } : {}),
      ...(retainedWorkdir ? { build_workdir: retainedWorkdir } : {}),
    };

    if (undefinedSelected.length > 0) {
      return {
        ok: false,
        command: "gate",
        ...envMeta,
        undefined_checks: undefinedSelected,
        evidence_path: resolvedEvidencePath,
        commit: git,
        message: `Requested check ID(s) not defined in project.config.json: ${undefinedSelected.join(", ")}`,
        fix_hint: "Define the requested check IDs under 'checks' (or 'stack') in project.config.json.",
      };
    }

    if (zeroExecuted) {
      return {
        ok: false,
        command: "gate",
        ...envMeta,
        executed_count: 0,
        missing_required_checks: missingRequiredChecks,
        evidence_path: resolvedEvidencePath,
        commit: git,
        message:
          missingRequiredChecks.length > 0
            ? `Missing required check(s): ${missingRequiredChecks.join(", ")} (0 executed)`
            : "Zero verification commands executed (Fail-Closed).",
        fix_hint: "Configure checks in project.config.json (under 'checks' or 'stack.*').",
      };
    }

    if (policyMismatches.length > 0) {
      return {
        ok: false,
        command: "gate",
        ...envMeta,
        executed_count: executed.length,
        executed,
        policy_mismatches: policyMismatches,
        evidence_path: resolvedEvidencePath,
        commit: git,
        policy_changed_files: policyChangedFiles,
        message: `Gate policy command mismatch for: ${policyMismatches.map((m) => m.id).join(", ")}`,
        fix_hint: "Restore the check commands in project.config.json to match pinnedCommands in the gate policy.",
      };
    }

    if (missingRequiredChecks.length > 0) {
      return {
        ok: false,
        command: "gate",
        ...envMeta,
        executed_count: executed.length,
        executed,
        missing_required_checks: missingRequiredChecks,
        evidence_path: resolvedEvidencePath,
        commit: git,
        policy_changed_files: policyChangedFiles,
        message: `Required check(s) missing from project.config.json: ${missingRequiredChecks.join(", ")}`,
        fix_hint: "Add all required check IDs to project.config.json and re-run `orch-kit gate`.",
      };
    }

    if (failedChecks.length > 0) {
      const firstFail = failedChecks[0];
      return {
        ok: false,
        command: "gate",
        ...envMeta,
        executed_count: executed.length,
        executed,
        failed: firstFail,
        failed_checks: failedChecks,
        evidence_path: resolvedEvidencePath,
        commit: git,
        policy_changed_files: policyChangedFiles,
        message: `Verification check failed (${firstFail.id}): ${firstFail.command}`,
        fix_hint: `Fix the failing check '${firstFail.id}' and re-run \`orch-kit gate\`.`,
      };
    }

    return {
      ok: true,
      command: "gate",
      ...envMeta,
      executed_count: executed.length,
      executed,
      required_checks: policy.requiredChecks,
      evidence_path: resolvedEvidencePath,
      commit: git,
      policy_changed_files: policyChangedFiles,
      message: `orch-kit hard gate passed (${executed.length} check(s) executed${policy.requiredChecks.length > 0 ? `, ${policy.requiredChecks.length} required` : ""}${useIsolatedBuild ? ", isolated build dir" : ""})`,
    };
  } finally {
    if (buildPrep && buildPrep.isTemp && !keepWorkdir) {
      fs.rmSync(buildPrep.buildDir, { recursive: true, force: true });
    }
  }
}

export function verifyGateEvidence(evidencePathsArg, options = {}) {
  const {
    targetDir = process.cwd(),
    policyPath = null,
    requireChecks = [],
    expectedCommit = null,
    requireSignature = false,
    signKeyEnv = null,
  } = options;

  const mustVerifySig = Boolean(requireSignature || signKeyEnv);
  const effectiveSignKeyEnv = signKeyEnv || DEFAULT_SIGN_KEY_ENV;
  let verifyKey = null;
  if (mustVerifySig) {
    const val = process.env[effectiveSignKeyEnv];
    if (!val || !String(val).trim()) {
      return {
        ok: false,
        command: "gate --verify-evidence",
        message: `Signature verification key environment variable '${effectiveSignKeyEnv}' is not set or empty.`,
        fix_hint: `Export ${effectiveSignKeyEnv} before running --verify-evidence with --require-signature.`,
      };
    }
    verifyKey = String(val);
  }

  const paths = parseCsvList(evidencePathsArg);
  if (paths.length === 0) {
    return {
      ok: false,
      command: "gate --verify-evidence",
      message: "No evidence file paths provided.",
      fix_hint: "Pass one or more evidence JSON paths via --verify-evidence <path1,path2>.",
    };
  }

  let policy = {
    source: "none",
    path: null,
    sha256: null,
    requiredChecks: [],
    pinnedCommands: {},
    protectedPolicyPaths: [],
  };

  try {
    const cfgPath = path.join(targetDir, "project.config.json");
    const cfg = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, "utf8")) : {};
    policy = buildEffectivePolicy(cfg, { policyPath, requireChecks });
  } catch (err) {
    return {
      ok: false,
      command: "gate --verify-evidence",
      message: err.message,
      fix_hint: "Verify the --policy file path and schema.",
    };
  }

  if (policy.requiredChecks.length === 0) {
    return {
      ok: false,
      command: "gate --verify-evidence",
      message: "No required check IDs specified for evidence verification (Fail-Closed).",
      fix_hint: "Provide required check IDs via --policy <file>, --require <id1,id2>, or project.config.json#gate.requiredChecks.",
    };
  }

  const mergedChecks = {};
  const commitsSeen = new Set();
  const missingCommitFiles = [];
  const commitMismatches = [];
  const signatureFailures = [];
  const loadedFiles = [];

  for (const rawPath of paths) {
    const full = path.resolve(targetDir, rawPath);
    if (!fs.existsSync(full)) {
      return {
        ok: false,
        command: "gate --verify-evidence",
        message: `Evidence file not found: ${full}`,
        fix_hint: "Ensure all CI jobs produced their --evidence JSON artifact before verification.",
      };
    }
    let ev;
    try {
      ev = JSON.parse(fs.readFileSync(full, "utf8"));
    } catch (err) {
      return {
        ok: false,
        command: "gate --verify-evidence",
        message: `Failed to parse evidence JSON (${full}): ${err.message}`,
        fix_hint: "Re-generate the evidence file using `orch-kit gate --evidence <path>`.",
      };
    }
    if (ev.schemaVersion !== EVIDENCE_SCHEMA_VERSION || !ev.checks || typeof ev.checks !== "object") {
      return {
        ok: false,
        command: "gate --verify-evidence",
        message: `Invalid evidence schema in ${full}.`,
        fix_hint: "Generate evidence using orch-kit gate --evidence.",
      };
    }

    if (verifyKey) {
      const sigRes = verifyEvidenceSignature(ev, verifyKey);
      if (!sigRes.valid) {
        signatureFailures.push({ file: full, reason: sigRes.reason });
      }
    }

    loadedFiles.push(full);
    const sha = ev.commit?.sha || null;
    if (sha) commitsSeen.add(sha);
    else missingCommitFiles.push(full);
    if (expectedCommit && sha !== expectedCommit) {
      commitMismatches.push({ file: full, expected: expectedCommit, actual: sha });
    }

    for (const [id, result] of Object.entries(ev.checks)) {
      mergedChecks[id] = result;
    }
  }

  if (signatureFailures.length > 0) {
    return {
      ok: false,
      command: "gate --verify-evidence",
      signature_failures: signatureFailures,
      message: `Evidence HMAC-SHA256 signature verification failed for ${signatureFailures.length} file(s).`,
      fix_hint: "Regenerate evidence using the trusted signing key via `--sign-key-env`.",
    };
  }

  if (commitMismatches.length > 0) {
    return {
      ok: false,
      command: "gate --verify-evidence",
      commit_mismatches: commitMismatches,
      message: `Evidence commit SHA mismatch (expected ${expectedCommit}).`,
      fix_hint: "Re-run verification checks on the current HEAD commit.",
    };
  }

  if (commitsSeen.size > 1 || (commitsSeen.size > 0 && missingCommitFiles.length > 0)) {
    return {
      ok: false,
      command: "gate --verify-evidence",
      commits_seen: [...commitsSeen],
      missing_commit_files: missingCommitFiles,
      message: `Evidence files have inconsistent or missing commit SHAs (${[...commitsSeen].join(", ") || "none"})`,
      fix_hint: "All required checks must be verified against the same commit SHA.",
    };
  }

  const missingRequired = [];
  const failedRequired = [];
  const policyMismatches = [];

  for (const reqId of policy.requiredChecks) {
    const res = mergedChecks[reqId];
    if (!res) {
      missingRequired.push(reqId);
      continue;
    }
    const pinned = policy.pinnedCommands[reqId];
    if (pinned) {
      const cmdMismatch = res.command !== pinned.command;
      const dirMismatch =
        pinned.dir !== null && normalizeDir(res.cwd) !== normalizeDir(pinned.dir);
      if (cmdMismatch || dirMismatch) {
        policyMismatches.push({
          id: reqId,
          expected: pinned,
          actual: { command: res.command, cwd: normalizeDir(res.cwd) },
        });
        continue;
      }
    }
    if (res.status !== "pass" || res.exitCode !== 0) {
      failedRequired.push({ id: reqId, status: res.status, exitCode: res.exitCode });
    }
  }

  if (missingRequired.length > 0 || failedRequired.length > 0 || policyMismatches.length > 0) {
    const parts = [];
    if (missingRequired.length > 0) parts.push(`missing: ${missingRequired.join(", ")}`);
    if (failedRequired.length > 0) parts.push(`failed: ${failedRequired.map((f) => f.id).join(", ")}`);
    if (policyMismatches.length > 0) parts.push(`policy mismatch: ${policyMismatches.map((m) => m.id).join(", ")}`);

    return {
      ok: false,
      command: "gate --verify-evidence",
      commit: expectedCommit || [...commitsSeen][0] || null,
      required_checks: policy.requiredChecks,
      missing_required_checks: missingRequired,
      failed_required_checks: failedRequired,
      policy_mismatches: policyMismatches,
      message: `Merge gate evidence check failed (${parts.join("; ")})`,
      fix_hint: "Ensure every required check ran cleanly against the target commit with policy-approved commands.",
    };
  }

  return {
    ok: true,
    command: "gate --verify-evidence",
    commit: expectedCommit || [...commitsSeen][0] || null,
    signature_verified: Boolean(verifyKey),
    evidence_files: loadedFiles,
    required_checks: policy.requiredChecks,
    verified_checks: policy.requiredChecks.map((id) => ({
      id,
      command: mergedChecks[id].command,
      durationMs: mergedChecks[id].durationMs,
    })),
    message: `Merge gate evidence verified (${policy.requiredChecks.length}/${policy.requiredChecks.length} required checks passed${verifyKey ? ", HMAC-SHA256 signed" : ""})`,
  };
}

export function signGateEvidence(evidencePathArg, options = {}) {
  const {
    targetDir = process.cwd(),
    policyPath = null,
    requireChecks = [],
    expectedCommit = null,
    signKeyEnv = null,
    outPath = null,
  } = options;

  const effectiveSignKeyEnv = signKeyEnv || DEFAULT_SIGN_KEY_ENV;
  const val = process.env[effectiveSignKeyEnv];
  if (!val || !String(val).trim()) {
    return {
      ok: false,
      command: "gate --sign-evidence",
      message: `Signing key environment variable '${effectiveSignKeyEnv}' is not set or empty.`,
      fix_hint: `Export ${effectiveSignKeyEnv} in a trusted signing step/job before running --sign-evidence.`,
    };
  }
  const signingKey = String(val);

  if (!evidencePathArg) {
    return {
      ok: false,
      command: "gate --sign-evidence",
      message: "Missing evidence file path for --sign-evidence.",
      fix_hint: "Pass an existing evidence JSON file via --sign-evidence <path>.",
    };
  }

  const full = path.resolve(targetDir, evidencePathArg);
  if (!fs.existsSync(full)) {
    return {
      ok: false,
      command: "gate --sign-evidence",
      message: `Evidence file not found: ${full}`,
      fix_hint: "Generate evidence via `orch-kit gate --evidence <path>` before signing.",
    };
  }

  let ev;
  try {
    ev = JSON.parse(fs.readFileSync(full, "utf8"));
  } catch (err) {
    return {
      ok: false,
      command: "gate --sign-evidence",
      message: `Failed to parse evidence JSON (${full}): ${err.message}`,
      fix_hint: "Regenerate the evidence file before signing.",
    };
  }

  if (ev.schemaVersion !== EVIDENCE_SCHEMA_VERSION || !ev.checks || typeof ev.checks !== "object") {
    return {
      ok: false,
      command: "gate --sign-evidence",
      message: `Invalid evidence schema in ${full}.`,
      fix_hint: "Generate evidence using orch-kit gate --evidence.",
    };
  }

  if (ev.ok !== true) {
    return {
      ok: false,
      command: "gate --sign-evidence",
      evidence_path: full,
      message: `Refusing to sign failed or incomplete evidence (${full}, ok=${String(ev.ok)}).`,
      fix_hint: "Fix failing verification checks and regenerate passing evidence before signing.",
    };
  }

  if (expectedCommit && ev.commit?.sha !== expectedCommit) {
    return {
      ok: false,
      command: "gate --sign-evidence",
      evidence_path: full,
      expected_commit: expectedCommit,
      actual_commit: ev.commit?.sha || null,
      message: `Evidence commit SHA mismatch (expected ${expectedCommit}, got ${ev.commit?.sha || "none"}).`,
      fix_hint: "Ensure evidence was generated for the target commit before signing.",
    };
  }

  if (policyPath || parseCsvList(requireChecks).length > 0) {
    const verifyRes = verifyGateEvidence([full], {
      targetDir,
      policyPath,
      requireChecks,
      expectedCommit,
      requireSignature: false,
      signKeyEnv: null,
    });
    if (!verifyRes.ok) {
      return {
        ...verifyRes,
        command: "gate --sign-evidence",
      };
    }
  }

  const signedEvidence = {
    ...ev,
    signature: {
      algorithm: "hmac-sha256",
      keyId: `env:${effectiveSignKeyEnv}`,
      digest: computeEvidenceHmac(ev, signingKey),
    },
  };

  const dest = outPath ? path.resolve(targetDir, outPath) : full;
  atomicWriteJson(dest, signedEvidence);

  return {
    ok: true,
    command: "gate --sign-evidence",
    evidence_path: dest,
    commit: signedEvidence.commit?.sha || null,
    signature_algorithm: "hmac-sha256",
    key_id: `env:${effectiveSignKeyEnv}`,
    message: `Signed verified gate evidence with HMAC-SHA256 at ${dest}`,
  };
}
