#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { listAvailableSkills, runDoctor } from "../lib/doctor.mjs";
import { executeGate, signGateEvidence, verifyGateEvidence } from "../lib/gate.mjs";
import { MANIFEST_REL_PATH, parseCsvList } from "../lib/manifest.mjs";
import { addSkills, removeSkills, syncKit } from "../lib/sync.mjs";
import {
  DEFAULT_TODO_LOCK_REL_PATH,
  createTodoLock,
  generatePrTable,
  loadTodoLock,
  verifyDiffScope,
  verifyTodoReport,
} from "../lib/todo.mjs";
import {
  auditWorkspaceChanges,
  cleanupReadOnlyView,
  prepareReadOnlyView,
  runInReadOnlyView,
  saveWorkspaceSnapshot,
} from "../lib/workspace.mjs";

const __filename = fileURLToPath(import.meta.url);
const kitRoot = path.resolve(path.dirname(__filename), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(kitRoot, "package.json"), "utf8"));
const argv = process.argv.slice(2);
const cmd = argv[0] || "help";

function getFlagValue(flagName) {
  const idx = argv.indexOf(flagName);
  if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith("--")) {
    return argv[idx + 1];
  }
  return null;
}

function getAllFlagValues(flagName) {
  const values = [];
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === flagName && argv[i + 1] && !argv[i + 1].startsWith("--")) {
      values.push(argv[i + 1]);
      i++;
    }
  }
  return values;
}

const hasFlag = (f) => argv.includes(f);
const jsonMode = hasFlag("--json");
const forceMode = hasFlag("--force");
const dryRunMode = hasFlag("--dry-run");
const isolatedMode = hasFlag("--isolated");
const keepWorkdirMode = hasFlag("--keep-workdir");
const diffScopeMode = hasFlag("--diff-scope");
const minimalMode = hasFlag("--minimal");
const strictMode = hasFlag("--strict");
const requireSignatureMode = hasFlag("--require-signature");
const noFailFastMode = hasFlag("--no-fail-fast");
const noSymlinkNodeModulesMode = hasFlag("--no-symlink-node-modules");
const noVerifyEvidencePathsMode = hasFlag("--no-verify-evidence-paths");
const ignoreLockMode = hasFlag("--ignore-lock");
const dirArg = getFlagValue("--dir");
const skillsFlagArgs = getAllFlagValues("--skills");
const todoFileArg = getFlagValue("--todo");
const lockFileArg = getFlagValue("--lock");
const fromFileArg = getFlagValue("--from");
const outFileArg = getFlagValue("--out");
const requestFileArg = getFlagValue("--request-file");
const expectArg = getFlagValue("--expect");
const policyFileArg = getFlagValue("--policy");
const evidenceFileArg = getFlagValue("--evidence");
const signEvidenceArg = getFlagValue("--sign-evidence");
const signKeyEnvArg = getFlagValue("--sign-key-env");
const verifyEvidenceArg = getAllFlagValues("--verify-evidence");
const requireCheckArgs = getAllFlagValues("--require");
const selectedCheckArgs = getAllFlagValues("--check");
const changedFilesArgs = getAllFlagValues("--changed-files");
const commitArg = getFlagValue("--commit");
const baseRefArg = getFlagValue("--base-ref");
const headRefArg = getFlagValue("--head-ref");
const workdirArg = getFlagValue("--workdir");
const cmdArg = getFlagValue("--cmd");

// Extract positional arguments (excluding flags and flag values)
const FLAGS_WITH_VALUE = new Set([
  "--dir",
  "--skills",
  "--todo",
  "--lock",
  "--from",
  "--out",
  "--request-file",
  "--expect",
  "--policy",
  "--evidence",
  "--sign-evidence",
  "--sign-key-env",
  "--verify-evidence",
  "--require",
  "--check",
  "--changed-files",
  "--commit",
  "--base-ref",
  "--head-ref",
  "--workdir",
  "--cmd",
]);
const positional = [];
for (let i = 1; i < argv.length; i++) {
  if (FLAGS_WITH_VALUE.has(argv[i])) {
    i++;
    continue;
  }
  if (argv[i].startsWith("--")) continue;
  positional.push(argv[i]);
}
const targetDir = path.resolve(dirArg || positional[0] || process.cwd());

function emitResult(ok, payload, exitCode = ok ? 0 : 1) {
  if (jsonMode) {
    process.stdout.write(JSON.stringify({ ok, ...payload }, null, 2) + "\n");
  } else if (ok) {
    console.log(`[PASS] ${payload.message}`);
    if (Array.isArray(payload.policy_changed_files) && payload.policy_changed_files.length > 0) {
      console.log(`  ! Policy review required: modified ${payload.policy_changed_files.join(", ")}`);
    }
    if (payload.build_workdir) {
      console.log(`  * Isolated build workdir: ${payload.build_workdir}`);
    }
    if (payload.evidence_path) {
      console.log(`  * Evidence written: ${payload.evidence_path}`);
    }
  } else {
    console.error(`[FAIL] ${payload.message}`);
    if (Array.isArray(payload.conflicts) && payload.conflicts.length > 0) {
      for (const c of payload.conflicts) {
        console.error(`  ! [${c.reason}] ${c.path}: ${c.message}`);
      }
    }
    if (Array.isArray(payload.policy_mismatches) && payload.policy_mismatches.length > 0) {
      for (const m of payload.policy_mismatches) {
        console.error(
          `  ! [policy_mismatch] ${m.id}: expected '${m.expected.command}', got '${m.actual.command}'`
        );
      }
    }
    if (payload.evidence_path) {
      console.error(`  * Evidence written: ${payload.evidence_path}`);
    }
    if (payload.fix_hint) console.error(`  -> Fix: ${payload.fix_hint}`);
  }
  if (!ok) process.exit(exitCode);
}

function copyIfMissing(src, dest, label) {
  if (fs.existsSync(dest)) {
    if (!jsonMode) console.log(`  = ${label} already exists (preserved)`);
    return "preserved";
  }
  fs.copyFileSync(src, dest);
  if (!jsonMode) console.log(`  + ${label} created`);
  return "created";
}

function getNestedValue(obj, dottedPath) {
  return dottedPath
    .split(".")
    .reduce((acc, key) => (acc && acc[key] !== undefined ? acc[key] : undefined), obj);
}

/**
 * AST (JSON object) recursive variable substitution:
 * - Avoids string-escape corruption
 * - Drops array entries containing unresolved ${...} placeholders
 */
function resolveNode(node, cfg) {
  if (typeof node === "string") {
    let unresolved = false;
    const replaced = node.replace(/\$\{([a-zA-Z0-9_.-]+)\}/g, (_full, expr) => {
      const val = getNestedValue(cfg, expr);
      if (val === undefined || val === null || String(val).trim() === "") {
        unresolved = true;
        return "";
      }
      return String(val);
    });
    return unresolved ? null : replaced;
  }
  if (Array.isArray(node)) {
    return node.map((item) => resolveNode(item, cfg)).filter((item) => item !== null);
  }
  if (node && typeof node === "object") {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      const resolved = resolveNode(v, cfg);
      if (resolved !== null) out[k] = resolved;
    }
    return out;
  }
  return node;
}

function resolveRegistry(dir) {
  const regPath = path.join(dir, ".agents/orchestration/registry.json");
  const cfgPath = path.join(dir, "project.config.json");
  if (!fs.existsSync(regPath) || !fs.existsSync(cfgPath)) return;

  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  const regObj = JSON.parse(fs.readFileSync(regPath, "utf8"));
  const resolvedObj = resolveNode(regObj, cfg);

  const outPath = path.join(dir, ".agents/.resolved-registry.json");
  fs.writeFileSync(outPath, JSON.stringify(resolvedObj, null, 2) + "\n", "utf8");
  if (!jsonMode) console.log("  + .agents/.resolved-registry.json resolved from project.config.json");
}

function printSyncSummary(res) {
  if (jsonMode) return;
  const s = res.summary;
  if (s.recovered_from_tx) {
    console.log("  ~ Recovered from an interrupted previous update transaction");
  }
  console.log(
    `  * Managed files: +${s.created} created, ~${s.updated} updated, =${s.adopted} adopted, ${s.unchanged} unchanged, -${s.removed} removed`
  );
  console.log(`  * Claude skills mode: ${res.claudeSkillsMode}`);
  if (res.localOverridesStatus === "created") {
    console.log("  + .agents/local-overrides/ created");
  } else if (res.localOverridesStatus === "preserved") {
    console.log("  = .agents/local-overrides/ preserved");
  }
  if (s.preserved_untracked.length > 0) {
    console.log(`  = Preserved untracked skills: ${s.preserved_untracked.join(", ")}`);
  }
}

function runTodoVerify(todoPath, dir) {
  let expectCount = null;
  if (expectArg !== null) {
    if (!/^\d+$/.test(expectArg)) {
      emitResult(false, {
        command: "gate --todo",
        message: `Invalid --expect value: ${expectArg}`,
        fix_hint: "Pass a positive integer to --expect <N>.",
      });
    }
    expectCount = Number(expectArg);
  }

  const res = verifyTodoReport(todoPath, {
    lockPath: lockFileArg,
    expectCount,
    targetDir: dir,
    verifyEvidencePaths: !noVerifyEvidencePathsMode,
  });
  const { ok, ...payload } = res;
  emitResult(ok, payload);
}

function runTodoCommand() {
  const subcmd = positional[0];
  if (subcmd === "pr-table") {
    if (!todoFileArg) {
      emitResult(false, {
        command: "todo pr-table",
        message: "Missing required --todo <report> argument.",
        fix_hint: "Use `orch-kit todo pr-table --todo <report> --lock <lock.json> [--evidence <ev.json>]`.",
      });
    }
    const workDir = path.resolve(dirArg || positional[1] || process.cwd());
    const res = generatePrTable(todoFileArg, {
      lockPath: lockFileArg,
      evidencePath: evidenceFileArg,
      outPath: outFileArg,
      targetDir: workDir,
      verifyEvidencePaths: !noVerifyEvidencePathsMode,
    });
    if (!res.ok) {
      const { ok, ...payload } = res;
      emitResult(ok, payload);
      return;
    }
    if (jsonMode) {
      const { ok, ...payload } = res;
      emitResult(ok, payload);
    } else if (res.out_path) {
      console.log(`[PASS] ${res.message}`);
    } else {
      process.stdout.write(res.markdown);
    }
    return;
  }

  if (subcmd !== "lock") {
    emitResult(false, {
      command: "todo",
      message: `Unknown todo subcommand: ${subcmd || "(none)"}`,
      fix_hint: "Use `orch-kit todo lock --from <spec>` or `orch-kit todo pr-table --todo <report> --lock <lock>`.",
    });
  }
  if (!fromFileArg) {
    emitResult(false, {
      command: "todo lock",
      message: "Missing required --from <path> argument.",
      fix_hint: "Pass a Markdown or JSON requirement spec via --from <path>.",
    });
  }
  const workDir = path.resolve(dirArg || positional[1] || process.cwd());
  const res = createTodoLock(fromFileArg, {
    outPath: outFileArg,
    requestFile: requestFileArg,
    targetDir: workDir,
  });
  const { ok, ...payload } = res;
  emitResult(ok, payload);
}

function runVerifyEnvCommand() {
  const subcmd = positional[0];
  const srcOrTarget = path.resolve(positional[1] || process.cwd());

  if (subcmd === "prepare-ro") {
    try {
      const view = prepareReadOnlyView(srcOrTarget, { outDir: outFileArg });
      emitResult(true, {
        command: "verify-env prepare-ro",
        source_dir: view.sourceDir,
        readonly_dir: view.readOnlyDir,
        os_enforced: view.osEnforced,
        ...(view.warning ? { warning: view.warning } : {}),
        message: `Prepared OS-enforced read-only review view at ${view.readOnlyDir}`,
      });
    } catch (err) {
      emitResult(false, {
        command: "verify-env prepare-ro",
        message: `Failed to prepare read-only view: ${err.message}`,
        fix_hint: "Provide an existing source directory and a distinct --out path.",
      });
    }
    return;
  }

  if (subcmd === "run-ro") {
    if (!cmdArg) {
      emitResult(false, {
        command: "verify-env run-ro",
        message: "Missing required --cmd <command> argument.",
        fix_hint: "Use `orch-kit verify-env run-ro [dir] --cmd \"<command>\"`.",
      });
    }
    try {
      const res = runInReadOnlyView(srcOrTarget, cmdArg, {
        outDir: outFileArg,
        keepDir: keepWorkdirMode,
        stdio: jsonMode ? "pipe" : "inherit",
      });
      emitResult(
        res.ok,
        {
          command: "verify-env run-ro",
          source_dir: res.sourceDir,
          readonly_dir: res.readOnlyDir,
          os_enforced: res.osEnforced,
          exit_code: res.exitCode,
          ...(jsonMode ? { stdout: res.stdout, stderr: res.stderr } : {}),
          ...(res.warning ? { warning: res.warning } : {}),
          message: res.ok
            ? `Command succeeded in read-only view (exit 0)`
            : `Command failed in read-only view (exit ${res.exitCode})`,
          ...(!res.ok
            ? {
                fix_hint:
                  "Write attempts inside a read-only view are denied by the OS. Run build/test commands in an isolated writable directory via `orch-kit gate --isolated`.",
              }
            : {}),
        },
        res.exitCode || 1
      );
    } catch (err) {
      emitResult(false, {
        command: "verify-env run-ro",
        message: `Read-only execution failed: ${err.message}`,
      });
    }
    return;
  }

  if (subcmd === "cleanup") {
    if (!positional[1]) {
      emitResult(false, {
        command: "verify-env cleanup",
        message: "Missing directory path to clean up.",
        fix_hint: "Use `orch-kit verify-env cleanup <readonly-dir>`.",
      });
    }
    try {
      const removed = cleanupReadOnlyView(srcOrTarget);
      emitResult(true, {
        command: "verify-env cleanup",
        target: srcOrTarget,
        removed,
        message: removed
          ? `Cleaned up read-only view: ${srcOrTarget}`
          : `Directory already removed: ${srcOrTarget}`,
      });
    } catch (err) {
      emitResult(false, {
        command: "verify-env cleanup",
        message: `Failed to clean up ${srcOrTarget}: ${err.message}`,
      });
    }
    return;
  }

  emitResult(false, {
    command: "verify-env",
    message: `Unknown verify-env subcommand: ${subcmd || "(none)"}`,
    fix_hint: "Use `prepare-ro`, `run-ro`, or `cleanup`.",
  });
}

function runGate(dir) {
  if (todoFileArg) {
    runTodoVerify(todoFileArg, dir);
    return;
  }

  if (diffScopeMode) {
    const res = verifyDiffScope(dir, {
      lockPath: lockFileArg,
      baseRef: baseRefArg,
      headRef: headRefArg,
      changedFiles: changedFilesArgs.length > 0 ? changedFilesArgs : null,
    });
    const { ok, ...payload } = res;
    emitResult(ok, payload);
    return;
  }

  if (signEvidenceArg) {
    const res = signGateEvidence(signEvidenceArg, {
      targetDir: dir,
      policyPath: policyFileArg,
      requireChecks: requireCheckArgs,
      expectedCommit: commitArg,
      signKeyEnv: signKeyEnvArg,
      outPath: outFileArg,
    });
    const { ok, ...payload } = res;
    emitResult(ok, payload);
    return;
  }

  if (verifyEvidenceArg.length > 0) {
    const res = verifyGateEvidence(verifyEvidenceArg, {
      targetDir: dir,
      policyPath: policyFileArg,
      requireChecks: requireCheckArgs,
      expectedCommit: commitArg,
      requireSignature: requireSignatureMode,
      signKeyEnv: signKeyEnvArg,
    });
    const { ok, ...payload } = res;
    emitResult(ok, payload);
    return;
  }

  if (hasFlag("--snapshot")) {
    const res = saveWorkspaceSnapshot(dir);
    const { ok, ...payload } = res;
    emitResult(ok, payload);
    return;
  }

  if (hasFlag("--verify-readonly") || hasFlag("--audit-changes")) {
    const res = auditWorkspaceChanges(dir);
    const { ok, ...payload } = res;
    emitResult(ok, payload);
    return;
  }

  // Only resolve registry into targetDir when running in-place (never mutate sourceDir in isolated mode)
  if (!isolatedMode && !workdirArg && fs.existsSync(path.join(dir, "project.config.json"))) {
    resolveRegistry(dir);
  }

  const res = executeGate(dir, {
    policyPath: policyFileArg,
    requireChecks: requireCheckArgs,
    selectedChecks: selectedCheckArgs,
    evidencePath: evidenceFileArg,
    baseRef: baseRefArg,
    headRef: headRefArg,
    commitOverride: commitArg,
    isolated: isolatedMode,
    workdir: workdirArg,
    keepWorkdir: keepWorkdirMode,
    symlinkNodeModules: !noSymlinkNodeModulesMode,
    signKeyEnv: signKeyEnvArg,
    jsonMode,
    onCheckStart({ id, command, cwd }) {
      if (!jsonMode) console.log(`==> [gate] ${id}: ${command} (cwd: ${cwd})`);
    },
  });
  const { ok, ...payload } = res;
  emitResult(ok, payload);
}

function lockDefinesScopeFences(lockPath, dir) {
  try {
    const lock = loadTodoLock(lockPath, dir);
    const hasAllowed =
      (Array.isArray(lock.allowedPaths) && lock.allowedPaths.length > 0) ||
      lock.items.some((it) => Array.isArray(it.scopePaths) && it.scopePaths.length > 0);
    const hasForbidden = Array.isArray(lock.forbiddenPaths) && lock.forbiddenPaths.length > 0;
    return hasAllowed || hasForbidden;
  } catch {
    return true;
  }
}

function runUnifiedCheckCommand(dir) {
  const stages = [];

  // Stage 1: doctor (when initialized with a manifest)
  if (fs.existsSync(path.join(dir, MANIFEST_REL_PATH))) {
    const docRes = runDoctor(dir, kitRoot, { strict: strictMode });
    stages.push({ name: "doctor", ok: docRes.ok, message: docRes.message, result: docRes });
  }

  const defaultLockPath = path.join(dir, DEFAULT_TODO_LOCK_REL_PATH);
  const autoDetectedLock = !lockFileArg && !ignoreLockMode && fs.existsSync(defaultLockPath);
  const effectiveLockPath = lockFileArg || (autoDetectedLock ? defaultLockPath : null);

  // Stage 2: 1:1 TODO verification (when --todo is passed or an active TODO lock exists)
  if (todoFileArg) {
    let expectCount = null;
    if (expectArg !== null) {
      if (!/^\d+$/.test(expectArg)) {
        emitResult(false, {
          command: "check",
          message: `Invalid --expect value: ${expectArg}`,
          fix_hint: "Pass a positive integer to --expect <N>.",
        });
      }
      expectCount = Number(expectArg);
    }
    const todoRes = verifyTodoReport(todoFileArg, {
      lockPath: effectiveLockPath,
      expectCount,
      targetDir: dir,
      verifyEvidencePaths: !noVerifyEvidencePathsMode,
    });
    stages.push({ name: "todo", ok: todoRes.ok, message: todoRes.message, result: todoRes });
  } else if (effectiveLockPath && !ignoreLockMode) {
    const lockMsg = autoDetectedLock
      ? `Active TODO lock found at ${DEFAULT_TODO_LOCK_REL_PATH}, but no --todo <report> was provided.`
      : `TODO lock specified (${effectiveLockPath}), but no --todo <report> was provided.`;
    stages.push({
      name: "todo",
      ok: false,
      message: lockMsg,
      result: {
        ok: false,
        command: "gate --todo",
        lock_path: path.resolve(dir, effectiveLockPath),
        auto_detected_lock: autoDetectedLock,
        message: lockMsg,
        fix_hint:
          "Pass --todo <report.md|report.json>, remove the completed .agents/.todo-lock.json, or pass --ignore-lock.",
      },
    });
  }

  // Stage 3: Diff-scope verification (when --diff-scope is set, or active lock defines scope/forbidden fences)
  const shouldRunDiffScope =
    diffScopeMode ||
    (Boolean(effectiveLockPath) && changedFilesArgs.length > 0) ||
    (Boolean(effectiveLockPath) && !ignoreLockMode && lockDefinesScopeFences(effectiveLockPath, dir));

  if (shouldRunDiffScope) {
    const scopeRes = verifyDiffScope(dir, {
      lockPath: effectiveLockPath,
      baseRef: baseRefArg,
      headRef: headRefArg,
      changedFiles: changedFilesArgs.length > 0 ? changedFilesArgs : null,
    });
    stages.push({ name: "diff_scope", ok: scopeRes.ok, message: scopeRes.message, result: scopeRes });
  }

  // Stage 4: Required build/test hard gate (fail-fast skips expensive build if preflight failed)
  const failedPreflight = stages.filter((s) => !s.ok);
  const skippedStages = [];
  if (failedPreflight.length > 0 && !noFailFastMode) {
    const names = failedPreflight.map((s) => s.name).join(", ");
    stages.push({
      name: "gate",
      ok: false,
      skipped: true,
      reason: "preflight_failed",
      message: `Skipped build/test gate because preflight stage(s) failed (${names}). Pass --no-fail-fast to run anyway.`,
    });
    skippedStages.push("gate");
  } else {
    if (!isolatedMode && !workdirArg && fs.existsSync(path.join(dir, "project.config.json"))) {
      resolveRegistry(dir);
    }
    const gateRes = executeGate(dir, {
      policyPath: policyFileArg,
      requireChecks: requireCheckArgs,
      selectedChecks: selectedCheckArgs,
      evidencePath: evidenceFileArg,
      baseRef: baseRefArg,
      headRef: headRefArg,
      commitOverride: commitArg,
      isolated: isolatedMode,
      workdir: workdirArg,
      keepWorkdir: keepWorkdirMode,
      symlinkNodeModules: !noSymlinkNodeModulesMode,
      signKeyEnv: signKeyEnvArg,
      jsonMode,
      onCheckStart({ id, command, cwd }) {
        if (!jsonMode) console.log(`==> [check:gate] ${id}: ${command} (cwd: ${cwd})`);
      },
    });
    stages.push({ name: "gate", ok: gateRes.ok, skipped: false, message: gateRes.message, result: gateRes });
  }

  const failedStages = stages.filter((s) => !s.ok && !s.skipped);
  const passedCount = stages.filter((s) => s.ok).length;
  const allOk = failedStages.length === 0 && skippedStages.length === 0;

  if (!jsonMode) {
    console.log(`\n==> orch-kit check summary (${passedCount}/${stages.length} passed):`);
    for (const s of stages) {
      const tag = s.skipped ? "[SKIP]" : s.ok ? "[PASS]" : "[FAIL]";
      console.log(`  ${tag} ${s.name}: ${s.message}`);
    }
  }

  emitResult(allOk, {
    command: "check",
    target: dir,
    stages,
    failed_stages: failedStages.map((s) => s.name),
    skipped_stages: skippedStages,
    message: allOk
      ? `All ${stages.length} verification stage(s) passed`
      : `Unified check failed in stage(s): ${failedStages.map((s) => s.name).join(", ")}${skippedStages.length > 0 ? ` (skipped: ${skippedStages.join(", ")})` : ""}`,
    ...(!allOk
      ? { fix_hint: "Inspect the failing stage details above and re-run `orch-kit check`." }
      : {}),
  });
}

const MINIMAL_PRESET_SKILLS = ["sk-pm", "sk-dev", "sk-setup"];

function runListCommand() {
  const res = listAvailableSkills(targetDir, kitRoot);
  if (jsonMode) {
    process.stdout.write(JSON.stringify(res, null, 2) + "\n");
    return;
  }
  console.log(`Available orch-kit skills (${res.installed_count}/${res.total_available} installed in ${res.target}):\n`);
  for (const s of res.skills) {
    const mark = s.installed ? "[installed]" : "[available]";
    const deepTag = s.has_deep_reference ? " +deep.md" : "";
    console.log(
      `  ${mark} ${s.name.padEnd(14)} ${s.category.padEnd(14)} default:${s.default_weight.padEnd(8)}${deepTag}`
    );
  }
}

function runDoctorCommand() {
  const res = runDoctor(targetDir, kitRoot, { strict: strictMode });
  if (jsonMode) {
    process.stdout.write(JSON.stringify(res, null, 2) + "\n");
    if (!res.ok) process.exit(1);
    return;
  }
  console.log(`==> orch-kit doctor: ${res.target}`);
  for (const c of res.checks) {
    const tag = c.status === "pass" ? "[PASS]" : c.status === "warn" ? "[WARN]" : "[FAIL]";
    console.log(`  ${tag} ${c.id}: ${c.message}`);
    if (c.fix_hint) console.log(`         -> Fix: ${c.fix_hint}`);
  }
  console.log(`\n${res.ok ? "[PASS]" : "[FAIL]"} ${res.message}`);
  if (!res.ok) process.exit(1);
}

function runAddOrRemoveCommand(action) {
  const workDir = path.resolve(dirArg || process.cwd());
  if (!fs.existsSync(workDir)) {
    emitResult(false, {
      command: action,
      message: `Target directory does not exist: ${workDir}`,
    });
  }

  const skillNames = parseCsvList(positional);
  if (!jsonMode) {
    const verb = action === "add" ? "Adding" : "Removing";
    console.log(`==> ${verb} skill(s) [${skillNames.join(", ")}]${dryRunMode ? " (dry-run)" : ""}: ${workDir}`);
  }

  let res;
  try {
    res =
      action === "add"
        ? addSkills(workDir, kitRoot, skillNames, { force: forceMode, dryRun: dryRunMode })
        : removeSkills(workDir, kitRoot, skillNames, { force: forceMode, dryRun: dryRunMode });
  } catch (err) {
    emitResult(false, {
      command: action,
      target: workDir,
      message: `${action} failed: ${err.message}`,
      fix_hint: "Run `orch-kit list` to see available and installed skills.",
    });
  }

  if (!res.ok) {
    emitResult(false, {
      command: action,
      target: workDir,
      manifest_path: MANIFEST_REL_PATH,
      conflicts: res.conflicts,
      summary: res.summary,
      message: `Aborted ${action}: ${res.conflicts.length} conflict(s) detected. No files were overwritten.`,
      fix_hint: "Resolve the conflicting files or re-run with --force.",
    });
  }

  printSyncSummary(res);
  if (!dryRunMode) {
    resolveRegistry(workDir);
  }

  emitResult(true, {
    command: action,
    target: workDir,
    dry_run: dryRunMode,
    manifest_path: MANIFEST_REL_PATH,
    installed_skills: res.installedSkills,
    ...(action === "add"
      ? { added_skills: res.addedSkills, already_installed: res.alreadyInstalledSkills }
      : { removed_skills: res.removedSkills, remaining_skills: res.remainingSkills }),
    summary: res.summary,
    message: dryRunMode
      ? `Dry-run complete for ${action} (${skillNames.join(", ")})`
      : action === "add"
        ? `Installed skill(s): ${skillNames.join(", ")} (total installed: ${res.installedSkills.length})`
        : `Removed skill(s): ${skillNames.join(", ")} (remaining: ${res.remainingSkills.length})`,
  });
}

function runSyncCommand(commandName) {
  if (!fs.existsSync(targetDir)) {
    emitResult(false, {
      command: commandName,
      message: `Target directory does not exist: ${targetDir}`,
    });
  }

  let selectedSkills = null;
  if (commandName === "init") {
    const explicitSkills = parseCsvList(skillsFlagArgs);
    if (explicitSkills.length > 0) {
      selectedSkills = explicitSkills;
    } else if (minimalMode) {
      selectedSkills = MINIMAL_PRESET_SKILLS;
    }
  }

  if (!jsonMode) {
    const label = commandName === "init" ? "Installing orch-kit" : "Updating orch-kit";
    const suffix = dryRunMode ? " (dry-run)" : "";
    console.log(`==> ${label}${suffix}: ${targetDir}`);
  }

  let syncRes;
  try {
    syncRes = syncKit(targetDir, kitRoot, {
      force: forceMode,
      dryRun: dryRunMode,
      selectedSkills,
    });
  } catch (err) {
    emitResult(false, {
      command: commandName,
      target: targetDir,
      message: `${commandName} failed: ${err.message}`,
      fix_hint:
        "Inspect the reported file or manifest state, resolve any filesystem issue, and re-run the command to recover.",
    });
  }

  if (!syncRes.ok) {
    emitResult(false, {
      command: commandName,
      target: targetDir,
      manifest_path: MANIFEST_REL_PATH,
      claude_skills_mode: syncRes.claudeSkillsMode,
      conflicts: syncRes.conflicts,
      summary: syncRes.summary,
      message: `Aborted ${commandName}: ${syncRes.conflicts.length} conflict(s) detected. No files were overwritten.`,
      fix_hint:
        "Review the conflicting files (move project customizations to .agents/local-overrides/), or re-run with --force to overwrite managed kit paths.",
    });
  }

  printSyncSummary(syncRes);

  if (!dryRunMode) {
    if (commandName === "init") {
      copyIfMissing(
        path.join(kitRoot, "templates/project.config.json"),
        path.join(targetDir, "project.config.json"),
        "project.config.json"
      );
      copyIfMissing(
        path.join(kitRoot, "templates/AGENTS.md"),
        path.join(targetDir, "AGENTS.md"),
        "AGENTS.md"
      );
      copyIfMissing(
        path.join(kitRoot, "templates/CLAUDE.md"),
        path.join(targetDir, "CLAUDE.md"),
        "CLAUDE.md"
      );
    }
    resolveRegistry(targetDir);
  }

  const message = dryRunMode
    ? `Dry-run complete for ${commandName} (0 conflicts)`
    : commandName === "init"
      ? "Installation complete! Run '/sk-setup' in your agent session."
      : "Update complete!";

  emitResult(true, {
    command: commandName,
    target: targetDir,
    dry_run: dryRunMode,
    manifest_path: MANIFEST_REL_PATH,
    claude_skills_mode: syncRes.claudeSkillsMode,
    installed_skills: syncRes.installedSkills,
    summary: syncRes.summary,
    message,
  });
}

if (cmd === "init") {
  runSyncCommand("init");
} else if (cmd === "update") {
  runSyncCommand("update");
} else if (cmd === "list") {
  runListCommand();
} else if (cmd === "add") {
  runAddOrRemoveCommand("add");
} else if (cmd === "remove") {
  runAddOrRemoveCommand("remove");
} else if (cmd === "doctor") {
  runDoctorCommand();
} else if (cmd === "check") {
  runUnifiedCheckCommand(targetDir);
} else if (cmd === "todo") {
  runTodoCommand();
} else if (cmd === "verify-env") {
  runVerifyEnvCommand();
} else if (cmd === "gate") {
  runGate(targetDir);
} else if (cmd === "validate") {
  execFileSync(process.execPath, [path.join(kitRoot, "scripts/validate-kit.mjs")], {
    stdio: "inherit",
  });
} else {
  console.log(`orch-kit v${pkg.version} CLI

Usage:
  npx @jj2084jj/orch-kit init [dir] [--minimal | --skills <s1,s2>] [--force] [--dry-run] [--json]
      Install kit (all skills by default, or a minimal/custom subset) with SHA-256 manifest tracking
  npx @jj2084jj/orch-kit list [dir] [--json]
      List available skills, default weights, and installation status
  npx @jj2084jj/orch-kit add <skill...> [--dir <dir>] [--force] [--dry-run] [--json]
      Install individual skills (shadcn-style) into your repo with manifest tracking
  npx @jj2084jj/orch-kit remove <skill...> [--dir <dir>] [--force] [--dry-run] [--json]
      Safely remove installed kit skills (preserves modified files unless --force; never deletes user skills)
  npx @jj2084jj/orch-kit update [dir] [--force] [--dry-run] [--json]
      Safely update installed kit files and preserve user skills
  npx @jj2084jj/orch-kit doctor [dir] [--strict] [--json]
      Diagnose manifest integrity, .claude/skills links, project.config.json, and pending transactions
  npx @jj2084jj/orch-kit check [dir] [--isolated] [--policy <file>] [--lock <file>] [--todo <file>] [--diff-scope] [--ignore-lock] [--no-verify-evidence-paths] [--evidence <file>] [--sign-key-env <VAR>] [--no-fail-fast] [--strict] [--json]
      One-command unified verification pipeline (doctor -> todo -> diff-scope -> gate; auto-detects .agents/.todo-lock.json and fails fast before build on preflight errors)
  npx @jj2084jj/orch-kit todo lock --from <spec.md|spec.json> [--out <lock.json>] [--request-file <file>] [--json]
      Lock [1..N] requirement IDs, acceptance criteria, and scope fences before execution
  npx @jj2084jj/orch-kit todo pr-table --todo <report> --lock <lock.json> [--evidence <ev.json>] [--out <file>] [--json]
      Generate verified Markdown 1:1 PR reconciliation table and observed gate summary directly from CLI results
  npx @jj2084jj/orch-kit verify-env prepare-ro [dir] [--out <ro-dir>] [--json]
      Create an OS-enforced read-only review copy of source files
  npx @jj2084jj/orch-kit verify-env run-ro [dir] --cmd "<command>" [--keep-workdir] [--json]
      Run a review command inside an OS-enforced read-only workspace
  npx @jj2084jj/orch-kit verify-env cleanup <ro-dir> [--json]
      Restore write bits and remove a prepared read-only review directory
  npx @jj2084jj/orch-kit gate [dir] [--isolated | --workdir <empty-dir>] [--no-symlink-node-modules] [--keep-workdir] [--policy <file>] [--require <ids>] [--check <ids>] [--evidence <file>] [--sign-key-env <VAR>] [--base-ref <ref>] [--head-ref <ref>] [--json]
      Run Fail-Closed verification checks (optionally in a separate writable build copy with HMAC-signed evidence)
  npx @jj2084jj/orch-kit gate --sign-evidence <file> --sign-key-env <VAR> [--policy <file>] [--require <ids>] [--commit <sha>] [--out <file>] [--json]
      Sign verified passing evidence with HMAC-SHA256 in a separate post-execution step/job
  npx @jj2084jj/orch-kit gate --verify-evidence <file1,file2> [--policy <file>] [--require <ids>] [--commit <sha>] [--require-signature] [--sign-key-env <VAR>] [--json]
      Verify merged CI/agent check evidence against required check IDs, commit SHA, and optional HMAC-SHA256 signature
  npx @jj2084jj/orch-kit gate --todo <report.md|report.json> [--lock <lock.json>] [--expect <N>] [--no-verify-evidence-paths] [--json]
      Verify 1:1 TODO completion (missing/duplicate IDs, blocked items, completion evidence & referenced file paths)
  npx @jj2084jj/orch-kit gate [dir] --diff-scope --lock <lock.json> [--base-ref <ref>] [--head-ref <ref>] [--changed-files <f1,f2>] [--json]
      Verify changed files stay within locked scopePaths and violate zero forbiddenPaths (CI range via --base-ref + --head-ref; local combines committed + worktree)
  npx @jj2084jj/orch-kit gate --snapshot [dir]
      Save workspace SHA-256 snapshot for post-hoc change auditing
  npx @jj2084jj/orch-kit gate --audit-changes [dir]  (alias: --verify-readonly)
      Audit workspace changes against the saved snapshot
  npx @jj2084jj/orch-kit validate
      Validate agentskills.io spec and plugin manifests`);
}
