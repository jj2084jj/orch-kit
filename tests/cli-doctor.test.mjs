import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { MANIFEST_REL_PATH, TX_JOURNAL_REL_PATH } from "../lib/manifest.mjs";
import { makeTempDir, parseJsonStdout, runCli } from "./helpers.mjs";

test("list reports all available skills with weights and updates installed status accurately", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const before = parseJsonStdout(runCli(["list", dir, "--json"]));
  assert.equal(before.ok, true);
  assert.equal(before.total_available, 11);
  assert.equal(before.installed_count, 0);
  const pmInfo = before.skills.find((s) => s.name === "sk-pm");
  assert.equal(pmInfo.category, "user-invoked");
  assert.equal(pmInfo.default_weight, "standard");
  assert.equal(pmInfo.has_deep_reference, true);
  assert.equal(pmInfo.installed, false);
  const personaInfo = before.skills.find((s) => s.name === "sk-persona");
  assert.equal(personaInfo.category, "user-invoked");
  assert.equal(personaInfo.default_weight, "standard");
  assert.equal(personaInfo.has_deep_reference, true);

  assert.equal(runCli(["add", "sk-pm", "sk-dev", "--dir", dir, "--json"]).status, 0);

  const after = parseJsonStdout(runCli(["list", dir, "--json"]));
  assert.equal(after.installed_count, 2);
  assert.equal(after.skills.find((s) => s.name === "sk-pm").installed, true);
  assert.equal(after.skills.find((s) => s.name === "sk-dev").installed, true);
  assert.equal(after.skills.find((s) => s.name === "sk-arch").installed, false);
});

test("init --minimal installs only starter skills and update preserves that subset", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const initRes = runCli(["init", dir, "--minimal", "--json"]);
  assert.equal(initRes.status, 0, initRes.stderr);
  const initPayload = parseJsonStdout(initRes);
  assert.deepEqual(initPayload.installed_skills, ["sk-dev", "sk-pm", "sk-setup"]);
  assert.ok(fs.existsSync(path.join(dir, ".agents/skills/sk-pm/SKILL.md")));
  assert.ok(fs.existsSync(path.join(dir, ".claude/skills/sk-pm/SKILL.md")));
  assert.equal(fs.existsSync(path.join(dir, ".agents/skills/sk-arch")), false);

  // Subsequent update must NOT force unrequested skills back in
  const updRes = runCli(["update", dir, "--json"]);
  assert.equal(updRes.status, 0, updRes.stderr);
  assert.deepEqual(parseJsonStdout(updRes).installed_skills, ["sk-dev", "sk-pm", "sk-setup"]);
  assert.equal(fs.existsSync(path.join(dir, ".agents/skills/sk-arch")), false);
});

test("init --skills installs an exact custom subset and rejects unknown skill names", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const badRes = runCli(["init", dir, "--skills", "sk-pm,sk-does-not-exist", "--json"]);
  assert.equal(badRes.status, 1);
  assert.match(parseJsonStdout(badRes).message, /Unknown skill/);

  const okRes = runCli(["init", dir, "--skills", "sk-pm,sk-qa", "--json"]);
  assert.equal(okRes.status, 0, okRes.stderr);
  assert.deepEqual(parseJsonStdout(okRes).installed_skills, ["sk-pm", "sk-qa"]);
  assert.ok(fs.existsSync(path.join(dir, ".agents/skills/sk-qa/references/deep.md")));
  assert.equal(fs.existsSync(path.join(dir, ".agents/skills/sk-pr")), false);
});

test("add installs individual skills shadcn-style and preserves existing installed and user skills", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Pre-existing user skill
  fs.mkdirSync(path.join(dir, ".agents/skills/sk-personal"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".agents/skills/sk-personal/SKILL.md"), "# User skill\n");

  const first = runCli(["add", "sk-pm", "--dir", dir, "--json"]);
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(parseJsonStdout(first).installed_skills, ["sk-pm"]);

  const second = runCli(["add", "sk-verifier", "sk-security", "--dir", dir, "--json"]);
  assert.equal(second.status, 0, second.stderr);
  const payload = parseJsonStdout(second);
  assert.deepEqual(payload.installed_skills, ["sk-pm", "sk-security", "sk-verifier"]);
  assert.deepEqual(payload.added_skills, ["sk-verifier", "sk-security"]);

  assert.ok(fs.existsSync(path.join(dir, ".claude/skills/sk-verifier/SKILL.md")));
  assert.ok(fs.existsSync(path.join(dir, ".claude/skills/sk-security/references/deep.md")));
  assert.equal(
    fs.readFileSync(path.join(dir, ".agents/skills/sk-personal/SKILL.md"), "utf8"),
    "# User skill\n"
  );
});

test("remove cleanly uninstalls managed skills, protects modified skills, and refuses unmanaged user skills", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(
    runCli(["add", "sk-pm", "sk-arch", "sk-qa", "--dir", dir, "--json"]).status,
    0
  );
  fs.mkdirSync(path.join(dir, ".agents/skills/sk-personal"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".agents/skills/sk-personal/SKILL.md"), "# Mine\n");

  // Clean remove of untouched skill
  const remRes = runCli(["remove", "sk-arch", "--dir", dir, "--json"]);
  assert.equal(remRes.status, 0, remRes.stderr);
  assert.deepEqual(parseJsonStdout(remRes).remaining_skills, ["sk-pm", "sk-qa"]);
  assert.equal(fs.existsSync(path.join(dir, ".agents/skills/sk-arch")), false);
  assert.equal(fs.existsSync(path.join(dir, ".claude/skills/sk-arch")), false);

  // Refuse to remove unmanaged user skill
  const userRemRes = runCli(["remove", "sk-personal", "--dir", dir, "--json"]);
  assert.equal(userRemRes.status, 1);
  assert.match(parseJsonStdout(userRemRes).message, /unmanaged user skill/);
  assert.ok(fs.existsSync(path.join(dir, ".agents/skills/sk-personal/SKILL.md")));

  // Protect locally modified managed skill unless --force
  const qaPath = path.join(dir, ".agents/skills/sk-qa/SKILL.md");
  fs.writeFileSync(qaPath, "# Locally edited sk-qa\n");
  const conflictRes = runCli(["remove", "sk-qa", "--dir", dir, "--json"]);
  assert.equal(conflictRes.status, 1);
  assert.equal(parseJsonStdout(conflictRes).conflicts[0].reason, "modified-removed-managed");
  assert.ok(fs.existsSync(qaPath));

  // --force removes the edited managed skill while still preserving sk-personal
  const forceRes = runCli(["remove", "sk-qa", "--dir", dir, "--force", "--json"]);
  assert.equal(forceRes.status, 0, forceRes.stderr);
  assert.equal(fs.existsSync(path.join(dir, ".agents/skills/sk-qa")), false);
  assert.ok(fs.existsSync(path.join(dir, ".agents/skills/sk-personal/SKILL.md")));
});

test("doctor diagnoses healthy setups, warnings (--strict), and failures accurately", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 1. Uninitialized project -> fail
  const uninitRes = runCli(["doctor", dir, "--json"]);
  assert.equal(uninitRes.status, 1);
  const uninitPayload = parseJsonStdout(uninitRes);
  assert.equal(uninitPayload.ok, false);
  assert.equal(
    uninitPayload.checks.find((c) => c.id === "manifest").status,
    "fail"
  );

  // 2. Healthy initialized project -> pass (0 warnings, 0 fails)
  assert.equal(runCli(["init", dir, "--minimal", "--json"]).status, 0);
  const healthyRes = runCli(["doctor", dir, "--strict", "--json"]);
  assert.equal(healthyRes.status, 0, healthyRes.stderr);
  const healthyPayload = parseJsonStdout(healthyRes);
  assert.equal(healthyPayload.ok, true);
  assert.equal(healthyPayload.summary.fail, 0);
  assert.equal(healthyPayload.summary.warn, 0);

  // 3. Local edit to managed file -> warn (exit 0 normally, exit 1 with --strict)
  fs.writeFileSync(path.join(dir, ".agents/skills/sk-pm/SKILL.md"), "# Edited\n");
  const warnRes = runCli(["doctor", dir, "--json"]);
  assert.equal(warnRes.status, 0);
  assert.equal(
    parseJsonStdout(warnRes).checks.find((c) => c.id === "managed_integrity").status,
    "warn"
  );
  const strictWarnRes = runCli(["doctor", dir, "--strict", "--json"]);
  assert.equal(strictWarnRes.status, 1);

  // 4. Interrupted transaction journal -> fail
  const txJournal = path.join(dir, TX_JOURNAL_REL_PATH);
  fs.mkdirSync(path.dirname(txJournal), { recursive: true });
  fs.writeFileSync(txJournal, JSON.stringify({ schemaVersion: 1 }));
  const txFailRes = runCli(["doctor", dir, "--json"]);
  assert.equal(txFailRes.status, 1);
  assert.equal(
    parseJsonStdout(txFailRes).checks.find((c) => c.id === "transaction_state").status,
    "fail"
  );
  // Confirm manifest file path exists
  assert.ok(fs.existsSync(path.join(dir, MANIFEST_REL_PATH)));
});


test("orch-kit check runs unified doctor -> todo -> diff-scope -> isolated gate pipeline", (t) => {
  const dir = makeTempDir("orch-check-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(runCli(["init", dir, "--minimal", "--json"]).status, 0);
  fs.writeFileSync(
    path.join(dir, "project.config.json"),
    JSON.stringify({
      name: "unified-check",
      checks: { "app:test": "node -e \"process.exit(0)\"" },
      gate: { requiredChecks: ["app:test"] },
    })
  );

  // Create referenced source and test files on disk
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src/app.js"), "export const ok = true;\n");
  fs.writeFileSync(path.join(dir, "tests/app.test.js"), "// test\n");

  // Lock 2 requirements with scope fence
  const specPath = path.join(dir, "spec.md");
  fs.writeFileSync(
    specPath,
    [
      "Forbidden: .orch-kit/**",
      "- [ ] [1] Implement feature | acceptance: works | scope: src/app.js",
      "- [ ] [2] Add tests | acceptance: passes | scope: tests/app.test.js",
      "",
    ].join("\n")
  );
  const lockPath = path.join(dir, ".agents/.todo-lock.json");
  assert.equal(runCli(["todo", "lock", "--from", specPath, "--out", lockPath, "--json"]).status, 0);

  const reportPath = path.join(dir, "report.md");
  fs.writeFileSync(
    reportPath,
    [
      "- [x] [1] Implement feature | evidence: src/app.js updated",
      "- [x] [2] Add tests | evidence: tests/app.test.js passed",
      "",
    ].join("\n")
  );

  // All 4 stages pass in one command
  const evPath = path.join(dir, ".agents/.gate-evidence.json");
  const okRes = runCli(
    [
      "check",
      dir,
      "--isolated",
      "--lock",
      lockPath,
      "--todo",
      reportPath,
      "--diff-scope",
      "--changed-files",
      "src/app.js,tests/app.test.js",
      "--evidence",
      evPath,
      "--sign-key-env",
      "ORCH_KIT_SIGNING_KEY",
      "--json",
    ],
    undefined,
    { ORCH_KIT_SIGNING_KEY: "check-key" }
  );
  assert.equal(okRes.status, 0, okRes.stderr);
  const okPayload = parseJsonStdout(okRes);
  assert.equal(okPayload.ok, true);
  assert.deepEqual(
    okPayload.stages.map((s) => s.name),
    ["doctor", "todo", "diff_scope", "gate"]
  );
  assert.equal(okPayload.failed_stages.length, 0);

  // Fails cleanly when diff-scope detects an out-of-scope file
  const failRes = runCli([
    "check",
    dir,
    "--isolated",
    "--lock",
    lockPath,
    "--todo",
    reportPath,
    "--diff-scope",
    "--changed-files",
    "src/app.js,unauthorized.js",
    "--json",
  ]);
  assert.equal(failRes.status, 1);
  const failPayload = parseJsonStdout(failRes);
  assert.equal(failPayload.ok, false);
  assert.deepEqual(failPayload.failed_stages, ["diff_scope"]);
});


test("orch-kit check fails fast before running build gate on preflight failure unless --no-fail-fast", (t) => {
  const dir = makeTempDir("orch-failfast-");
  const markerFile = path.join(dir, "gate-executed.marker");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(runCli(["init", dir, "--minimal", "--json"]).status, 0);
  fs.writeFileSync(
    path.join(dir, "project.config.json"),
    JSON.stringify({
      name: "failfast-test",
      checks: {
        "app:build": "node -e \"require('fs').writeFileSync('gate-executed.marker','ran')\"",
      },
      gate: { requiredChecks: ["app:build"] },
    })
  );

  const specPath = path.join(dir, "spec.md");
  fs.writeFileSync(
    specPath,
    "- [ ] [1] Update src | acceptance: ok | scope: src/app.js\n"
  );
  const lockPath = path.join(dir, ".agents/.todo-lock.json");
  assert.equal(runCli(["todo", "lock", "--from", specPath, "--out", lockPath, "--json"]).status, 0);

  const incompleteReport = path.join(dir, "bad-report.md");
  fs.writeFileSync(incompleteReport, "- [ ] [1] Not done yet\n");

  // Default fail-fast: both todo and diff_scope fail and are reported together; gate is SKIPPED
  const ffRes = runCli([
    "check",
    dir,
    "--lock",
    lockPath,
    "--todo",
    incompleteReport,
    "--diff-scope",
    "--changed-files",
    "outside/file.js",
    "--json",
  ]);
  assert.equal(ffRes.status, 1);
  const ffPayload = parseJsonStdout(ffRes);
  assert.equal(ffPayload.ok, false);
  assert.deepEqual(ffPayload.failed_stages, ["todo", "diff_scope"]);
  assert.deepEqual(ffPayload.skipped_stages, ["gate"]);
  assert.equal(fs.existsSync(markerFile), false);

  // --no-fail-fast runs gate even when preflight failed
  const noFfRes = runCli([
    "check",
    dir,
    "--no-fail-fast",
    "--lock",
    lockPath,
    "--todo",
    incompleteReport,
    "--diff-scope",
    "--changed-files",
    "outside/file.js",
    "--json",
  ]);
  assert.equal(noFfRes.status, 1);
  const noFfPayload = parseJsonStdout(noFfRes);
  assert.deepEqual(noFfPayload.skipped_stages, []);
  assert.equal(fs.existsSync(markerFile), true);
});

test("orch-kit check auto-detects active .agents/.todo-lock.json unless --ignore-lock", (t) => {
  const dir = makeTempDir("orch-autolock-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(runCli(["init", dir, "--minimal", "--json"]).status, 0);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src/app.js"), "export const a = 1;\n");
  fs.writeFileSync(
    path.join(dir, "project.config.json"),
    JSON.stringify({
      name: "autolock-app",
      checks: { "app:test": "node -e \"process.exit(0)\"" },
      gate: { requiredChecks: ["app:test"] },
    })
  );

  const specPath = path.join(dir, "spec.md");
  fs.writeFileSync(specPath, "- [ ] [1] Update app | acceptance: ok | scope: src/app.js\n");
  const lockPath = path.join(dir, ".agents/.todo-lock.json");
  assert.equal(runCli(["todo", "lock", "--from", specPath, "--out", lockPath, "--json"]).status, 0);

  // 1. Calling `check --isolated` without --todo when .agents/.todo-lock.json exists MUST fail fast
  const missingTodoRes = runCli([
    "check",
    dir,
    "--isolated",
    "--changed-files",
    "src/app.js",
    "--json",
  ]);
  assert.equal(missingTodoRes.status, 1);
  const missingTodoPayload = parseJsonStdout(missingTodoRes);
  assert.deepEqual(missingTodoPayload.failed_stages, ["todo"]);
  assert.deepEqual(missingTodoPayload.skipped_stages, ["gate"]);

  // 2. Passing --todo (without repeating --lock or --diff-scope) automatically runs all 4 stages
  const reportPath = path.join(dir, "report.md");
  fs.writeFileSync(reportPath, "- [x] [1] Update app | evidence: src/app.js verified\n");
  const autoPassRes = runCli([
    "check",
    dir,
    "--isolated",
    "--todo",
    reportPath,
    "--changed-files",
    "src/app.js",
    "--json",
  ]);
  assert.equal(autoPassRes.status, 0, autoPassRes.stderr);
  assert.deepEqual(
    parseJsonStdout(autoPassRes).stages.map((s) => s.name),
    ["doctor", "todo", "diff_scope", "gate"]
  );

  // 3. Explicit --ignore-lock opts out cleanly
  const ignoreRes = runCli(["check", dir, "--isolated", "--ignore-lock", "--json"]);
  assert.equal(ignoreRes.status, 0, ignoreRes.stderr);
  assert.deepEqual(
    parseJsonStdout(ignoreRes).stages.map((s) => s.name),
    ["doctor", "gate"]
  );
});
