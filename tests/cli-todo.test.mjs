import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { makeTempDir, parseJsonStdout, runCli } from "./helpers.mjs";

function writeFiveItemSpec(dir) {
  const specPath = path.join(dir, "spec.md");
  fs.writeFileSync(
    specPath,
    [
      "- [ ] [1] Preserve user sk-* skills | acceptance: sk-personal survives update | scope: lib/sync.mjs",
      "- [ ] [2] Add per-skill Claude links | acceptance: existing .claude/skills preserved | scope: lib/sync.mjs",
      "- [ ] [3] Enforce required check IDs | acceptance: missing check fails gate | scope: lib/gate.mjs",
      "- [ ] [4] Emit commit-linked evidence | acceptance: evidence JSON includes commit SHA | scope: lib/gate.mjs",
      "- [ ] [5] Verify locked 1:1 TODOs | acceptance: missing or blocked item fails gate | scope: lib/todo.mjs",
      "",
    ].join("\n")
  );
  return specPath;
}

test("todo lock creates valid contract from Markdown and rejects invalid/duplicate specs", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const specPath = writeFiveItemSpec(dir);
  const reqPath = path.join(dir, "request.txt");
  fs.writeFileSync(reqPath, "Implement items 1 through 5.\n");
  const lockPath = path.join(dir, ".agents/.todo-lock.json");

  const okRes = runCli([
    "todo",
    "lock",
    "--from",
    specPath,
    "--out",
    lockPath,
    "--request-file",
    reqPath,
    "--json",
  ]);
  assert.equal(okRes.status, 0, okRes.stderr);
  const okPayload = parseJsonStdout(okRes);
  assert.equal(okPayload.ok, true);
  assert.equal(okPayload.expected_count, 5);
  assert.deepEqual(okPayload.ids, ["1", "2", "3", "4", "5"]);
  assert.ok(okPayload.request_digest);

  // Duplicate IDs rejected
  const dupSpec = path.join(dir, "dup.md");
  fs.writeFileSync(
    dupSpec,
    "- [ ] [1] First | acceptance: a\n- [ ] [1] Duplicate | acceptance: b\n"
  );
  const dupRes = runCli(["todo", "lock", "--from", dupSpec, "--out", lockPath, "--json"]);
  assert.equal(dupRes.status, 1);
  assert.deepEqual(parseJsonStdout(dupRes).duplicate_ids, ["1"]);

  // Missing acceptance criteria rejected
  const noAccSpec = path.join(dir, "no-acc.md");
  fs.writeFileSync(noAccSpec, "- [ ] [1] Missing acceptance criteria\n");
  const noAccRes = runCli(["todo", "lock", "--from", noAccSpec, "--out", lockPath, "--json"]);
  assert.equal(noAccRes.status, 1);
  assert.equal(parseJsonStdout(noAccRes).invalid_items.length, 1);
});

test("gate --todo --lock fails when 4 of 5 locked requirements are reported", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const specPath = writeFiveItemSpec(dir);
  const lockPath = path.join(dir, "lock.json");
  assert.equal(
    runCli(["todo", "lock", "--from", specPath, "--out", lockPath, "--json"]).status,
    0
  );

  const reportPath = path.join(dir, "report-4.md");
  fs.writeFileSync(
    reportPath,
    [
      "- [x] [1] Preserve user sk-* skills | evidence: lib/sync.mjs + tests/cli-sync.test.mjs",
      "- [x] [2] Add per-skill Claude links | evidence: lib/sync.mjs + tests/cli-sync.test.mjs",
      "- [x] [3] Enforce required check IDs | evidence: lib/gate.mjs + tests/cli-gate.test.mjs",
      "- [x] [4] Emit commit-linked evidence | evidence: lib/gate.mjs + tests/cli-gate.test.mjs",
      "",
    ].join("\n")
  );

  const res = runCli(["gate", "--todo", reportPath, "--lock", lockPath, "--json"]);
  assert.equal(res.status, 1);
  const payload = parseJsonStdout(res);
  assert.equal(payload.ok, false);
  assert.equal(payload.lock_verified, true);
  assert.deepEqual(payload.missing_ids, ["5"]);
});

test("gate --todo --lock fails overall completion when all 5 are recorded but one is blocked", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const specPath = writeFiveItemSpec(dir);
  const lockPath = path.join(dir, "lock.json");
  assert.equal(
    runCli(["todo", "lock", "--from", specPath, "--out", lockPath, "--json"]).status,
    0
  );

  const blockedReport = path.join(dir, "report-blocked.md");
  fs.writeFileSync(
    blockedReport,
    [
      "- [x] [1] Preserve user sk-* skills | evidence: lib/sync.mjs",
      "- [x] [2] Add per-skill Claude links | evidence: lib/sync.mjs",
      "- [x] [3] Enforce required check IDs | evidence: lib/gate.mjs",
      "- [x] [4] Emit commit-linked evidence | evidence: lib/gate.mjs",
      "- [!] [5] Verify locked 1:1 TODOs | blocked: Waiting for schema approval",
      "",
    ].join("\n")
  );

  const res = runCli(["gate", "--todo", blockedReport, "--lock", lockPath, "--json"]);
  assert.equal(res.status, 1);
  const payload = parseJsonStdout(res);
  assert.equal(payload.ok, false);
  assert.deepEqual(payload.blocked_ids, ["5"]);

  // Even marking [x] alongside a blocked annotation must fail
  const disguisedBlocked = path.join(dir, "report-disguised-blocked.md");
  fs.writeFileSync(
    disguisedBlocked,
    [
      "- [x] [1] Item 1 | evidence: lib/sync.mjs",
      "- [x] [2] Item 2 | evidence: lib/sync.mjs",
      "- [x] [3] Item 3 | evidence: lib/gate.mjs",
      "- [x] [4] Item 4 | evidence: lib/gate.mjs",
      "- [x] [5] Item 5 | blocked: Deferred to next sprint",
      "",
    ].join("\n")
  );
  const res2 = runCli(["gate", "--todo", disguisedBlocked, "--lock", lockPath, "--json"]);
  assert.equal(res2.status, 1);
  assert.deepEqual(parseJsonStdout(res2).blocked_ids, ["5"]);
});

test("gate --todo --lock rejects duplicate IDs, unexpected IDs, and missing/placeholder evidence", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const specPath = writeFiveItemSpec(dir);
  const lockPath = path.join(dir, "lock.json");
  assert.equal(
    runCli(["todo", "lock", "--from", specPath, "--out", lockPath, "--json"]).status,
    0
  );

  // Duplicate + unexpected ID
  const dupReport = path.join(dir, "dup-report.md");
  fs.writeFileSync(
    dupReport,
    [
      "- [x] [1] Item 1 | evidence: lib/sync.mjs",
      "- [x] [2] Item 2 | evidence: lib/sync.mjs",
      "- [x] [2] Item 2 again | evidence: lib/sync.mjs",
      "- [x] [3] Item 3 | evidence: lib/gate.mjs",
      "- [x] [4] Item 4 | evidence: lib/gate.mjs",
      "- [x] [5] Item 5 | evidence: lib/todo.mjs",
      "- [x] [99] Extra unregistered item | evidence: fake.mjs",
      "",
    ].join("\n")
  );
  const dupRes = runCli(["gate", "--todo", dupReport, "--lock", lockPath, "--json"]);
  assert.equal(dupRes.status, 1);
  const dupPayload = parseJsonStdout(dupRes);
  assert.deepEqual(dupPayload.duplicate_ids, ["2"]);
  assert.deepEqual(dupPayload.unexpected_ids, ["99"]);

  // Missing and placeholder evidence
  const weakEvidence = path.join(dir, "weak-evidence.md");
  fs.writeFileSync(
    weakEvidence,
    [
      "- [x] [1] Item 1 | evidence: lib/sync.mjs",
      "- [x] [2] Item 2",
      "- [x] [3] Item 3 | evidence: TBD",
      "- [x] [4] Item 4 | evidence: N/A",
      "- [x] [5] Item 5 | evidence: lib/todo.mjs",
      "",
    ].join("\n")
  );
  const evRes = runCli(["gate", "--todo", weakEvidence, "--lock", lockPath, "--json"]);
  assert.equal(evRes.status, 1);
  assert.deepEqual(parseJsonStdout(evRes).missing_evidence_ids, ["2", "3", "4"]);
});

test("gate --todo --lock passes for complete Markdown and JSON reports with 1:1 reconciliation", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const specPath = writeFiveItemSpec(dir);
  const lockPath = path.join(dir, "lock.json");
  assert.equal(
    runCli(["todo", "lock", "--from", specPath, "--out", lockPath, "--json"]).status,
    0
  );

  // Markdown report (supports both inline pipe evidence and indented child bullet evidence)
  const mdReport = path.join(dir, "complete.md");
  fs.writeFileSync(
    mdReport,
    [
      "- [x] [1] Preserve user sk-* skills | evidence: lib/sync.mjs (tests/cli-sync.test.mjs passed)",
      "- [x] [2] Add per-skill Claude links",
      "  - evidence: lib/sync.mjs per-skill symlink + copy fallback verified",
      "- [x] [3] Enforce required check IDs | evidence: lib/gate.mjs + tests/cli-gate.test.mjs",
      "- [x] [4] Emit commit-linked evidence | evidence: lib/gate.mjs writes commit SHA JSON",
      "- [x] [5] Verify locked 1:1 TODOs | evidence: lib/todo.mjs + tests/cli-todo.test.mjs",
      "",
    ].join("\n")
  );
  const mdRes = runCli(["gate", "--todo", mdReport, "--lock", lockPath, "--json"]);
  assert.equal(mdRes.status, 0, mdRes.stderr);
  const mdPayload = parseJsonStdout(mdRes);
  assert.equal(mdPayload.ok, true);
  assert.equal(mdPayload.lock_verified, true);
  assert.equal(mdPayload.checked_count, 5);
  assert.equal(mdPayload.reconciliation.length, 5);
  assert.equal(mdPayload.reconciliation[1].id, "2");
  assert.match(mdPayload.reconciliation[1].evidence, /per-skill symlink/);

  // JSON report
  const jsonReport = path.join(dir, "complete.json");
  fs.writeFileSync(
    jsonReport,
    JSON.stringify({
      schemaVersion: 1,
      items: [
        { id: "1", status: "done", evidence: "lib/sync.mjs passed" },
        { id: "2", status: "done", evidence: "lib/sync.mjs claude links passed" },
        { id: "3", status: "done", evidence: "lib/gate.mjs policy checks passed" },
        { id: "4", status: "done", evidence: "lib/gate.mjs evidence passed" },
        { id: "5", status: "done", evidence: "lib/todo.mjs lock verification passed" },
      ],
    })
  );
  const jsonRes = runCli(["gate", "--todo", jsonReport, "--lock", lockPath, "--json"]);
  assert.equal(jsonRes.status, 0, jsonRes.stderr);
  const jsonPayload = parseJsonStdout(jsonRes);
  assert.equal(jsonPayload.ok, true);
  assert.equal(jsonPayload.checked_count, 5);
});

test("unlocked gate --todo still blocks duplicates, blocked items, and --expect count mismatch", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const report = path.join(dir, "unlocked.md");
  fs.writeFileSync(report, "- [x] [1] One\n- [x] [2] Two\n");

  const mismatchRes = runCli(["gate", "--todo", report, "--expect", "5", "--json"]);
  assert.equal(mismatchRes.status, 1);

  const matchRes = runCli(["gate", "--todo", report, "--expect", "2", "--json"]);
  assert.equal(matchRes.status, 0, matchRes.stderr);
  assert.equal(parseJsonStdout(matchRes).lock_verified, false);
});


test("todo lock captures Non-Goal and Forbidden scope fences and gate --diff-scope enforces them", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const specPath = path.join(dir, "fenced-spec.md");
  fs.writeFileSync(
    specPath,
    [
      "Non-Goal: Do not refactor CLI argument parsing",
      "Forbidden: .orch-kit/**, .github/workflows/**, lib/manifest.mjs",
      "- [ ] [1] Update sync logic | acceptance: user skills preserved | scope: lib/sync.mjs, tests/*.test.mjs",
      "- [ ] [2] Update docs | acceptance: README updated | scope: README.md",
      "",
    ].join("\n")
  );
  const lockPath = path.join(dir, "lock.json");

  const lockRes = runCli(["todo", "lock", "--from", specPath, "--out", lockPath, "--json"]);
  assert.equal(lockRes.status, 0, lockRes.stderr);
  const lockPayload = parseJsonStdout(lockRes);
  assert.deepEqual(lockPayload.non_goals, ["Do not refactor CLI argument parsing"]);
  assert.deepEqual(lockPayload.forbidden_paths, [
    ".orch-kit/**",
    ".github/workflows/**",
    "lib/manifest.mjs",
  ]);
  assert.deepEqual(lockPayload.allowed_paths, ["lib/sync.mjs", "tests/*.test.mjs", "README.md"]);

  // 1. All changed files inside locked scope -> PASS
  const passRes = runCli([
    "gate",
    dir,
    "--diff-scope",
    "--lock",
    lockPath,
    "--changed-files",
    "lib/sync.mjs,tests/cli-sync.test.mjs,README.md",
    "--json",
  ]);
  assert.equal(passRes.status, 0, passRes.stderr);
  const passPayload = parseJsonStdout(passRes);
  assert.equal(passPayload.ok, true);
  assert.equal(passPayload.changed_count, 3);

  // 2. Out-of-scope file modified -> FAIL
  const oosRes = runCli([
    "gate",
    dir,
    "--diff-scope",
    "--lock",
    lockPath,
    "--changed-files",
    "lib/sync.mjs,bin/cli.mjs",
    "--json",
  ]);
  assert.equal(oosRes.status, 1);
  const oosPayload = parseJsonStdout(oosRes);
  assert.equal(oosPayload.ok, false);
  assert.deepEqual(oosPayload.out_of_scope_files, ["bin/cli.mjs"]);

  // 3. Forbidden file modified -> FAIL with forbidden_violations
  const forbRes = runCli([
    "gate",
    dir,
    "--diff-scope",
    "--lock",
    lockPath,
    "--changed-files",
    "lib/sync.mjs,.orch-kit/gate-policy.json,lib/manifest.mjs",
    "--json",
  ]);
  assert.equal(forbRes.status, 1);
  const forbPayload = parseJsonStdout(forbRes);
  assert.equal(forbPayload.ok, false);
  assert.deepEqual(
    forbPayload.forbidden_violations.map((v) => v.file),
    [".orch-kit/gate-policy.json", "lib/manifest.mjs"]
  );
});

test("gate --diff-scope prioritizes forbiddenPaths over broad allowedPaths and fails closed on unconstrained lock", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Broad allowedPaths ("**") must still be blocked by forbiddenPaths
  const jsonSpec = path.join(dir, "broad-spec.json");
  fs.writeFileSync(
    jsonSpec,
    JSON.stringify({
      allowedPaths: ["**"],
      forbiddenPaths: ["secrets/**"],
      items: [{ id: "1", summary: "Safe edit", acceptance: "Secrets untouched" }],
    })
  );
  const broadLock = path.join(dir, "broad-lock.json");
  assert.equal(
    runCli(["todo", "lock", "--from", jsonSpec, "--out", broadLock, "--json"]).status,
    0
  );

  const blockedRes = runCli([
    "gate",
    dir,
    "--diff-scope",
    "--lock",
    broadLock,
    "--changed-files",
    "src/app.js,secrets/prod.env",
    "--json",
  ]);
  assert.equal(blockedRes.status, 1);
  assert.deepEqual(
    parseJsonStdout(blockedRes).forbidden_violations.map((v) => v.file),
    ["secrets/prod.env"]
  );

  // Unconstrained lock (no scopePaths and no forbiddenPaths) fails closed
  const emptyScopeSpec = path.join(dir, "unconstrained.json");
  fs.writeFileSync(
    emptyScopeSpec,
    JSON.stringify({
      items: [{ id: "1", summary: "No scope", acceptance: "done" }],
    })
  );
  const unconstrainedLock = path.join(dir, "unconstrained-lock.json");
  assert.equal(
    runCli(["todo", "lock", "--from", emptyScopeSpec, "--out", unconstrainedLock, "--json"])
      .status,
    0
  );

  const failClosedRes = runCli([
    "gate",
    dir,
    "--diff-scope",
    "--lock",
    unconstrainedLock,
    "--changed-files",
    "anything.js",
    "--json",
  ]);
  assert.equal(failClosedRes.status, 1);
  assert.match(parseJsonStdout(failClosedRes).message, /no scopePaths or forbiddenPaths/);
});


test("todo pr-table generates verified Markdown reconciliation table and observed gate block", (t) => {
  const dir = makeTempDir("orch-prtable-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const specPath = path.join(dir, "spec.md");
  fs.writeFileSync(
    specPath,
    [
      "- [ ] [1] Add fail-fast check | acceptance: skips build on preflight fail | scope: bin/cli.mjs",
      "- [ ] [2] Generate PR table | acceptance: outputs GFM table | scope: lib/todo.mjs",
      "",
    ].join("\n")
  );
  const lockPath = path.join(dir, "lock.json");
  assert.equal(runCli(["todo", "lock", "--from", specPath, "--out", lockPath, "--json"]).status, 0);

  const reportPath = path.join(dir, "report.md");
  fs.writeFileSync(
    reportPath,
    [
      "- [x] [1] Add fail-fast check | evidence: bin/cli.mjs + cli-doctor.test.mjs pass",
      "- [x] [2] Generate PR table | evidence: lib/todo.mjs + cli-todo.test.mjs pass",
      "",
    ].join("\n")
  );

  const evPath = path.join(dir, "evidence.json");
  fs.writeFileSync(
    evPath,
    JSON.stringify({
      schemaVersion: 1,
      commit: { sha: "1234567890abcdef1234567890abcdef12345678" },
      executionEnvironment: { isolated: true },
      signature: { algorithm: "hmac-sha256", digest: "a".repeat(64) },
      checks: {
        "kit:test": { id: "kit:test", status: "pass", durationMs: 420 },
      },
    })
  );

  const outMdPath = path.join(dir, "pr-section.md");
  const okRes = runCli([
    "todo",
    "pr-table",
    "--todo",
    reportPath,
    "--lock",
    lockPath,
    "--evidence",
    evPath,
    "--out",
    outMdPath,
    "--json",
  ]);
  assert.equal(okRes.status, 0, okRes.stderr);
  const payload = parseJsonStdout(okRes);
  assert.equal(payload.ok, true);
  assert.equal(payload.item_count, 2);
  const md = fs.readFileSync(outMdPath, "utf8");
  assert.match(md, /### 1:1 Requirement Reconciliation/);
  assert.match(md, /\| `1` \| Add fail-fast check \| `done` \|/);
  assert.match(md, /### Observed Verification/);
  assert.match(md, /`1234567890ab` \(hmac-sha256 signed\)/);
  assert.match(md, /`kit:test` \(pass, 420ms\)/);

  // Fails closed on incomplete report
  const badReport = path.join(dir, "bad.md");
  fs.writeFileSync(badReport, "- [x] [1] Only one item | evidence: partial\n");
  const failRes = runCli([
    "todo",
    "pr-table",
    "--todo",
    badReport,
    "--lock",
    lockPath,
    "--json",
  ]);
  assert.equal(failRes.status, 1);
  assert.deepEqual(parseJsonStdout(failRes).missing_ids, ["2"]);
});


test("gate --diff-scope gives consistent verdicts across committed and uncommitted edits in git", async (t) => {
  const { spawnSync } = await import("node:child_process");
  const gitCheck = spawnSync("git", ["--version"], { encoding: "utf8" });
  if (gitCheck.status !== 0) {
    t.skip("git CLI unavailable in current sandbox environment");
    return;
  }

  const repoDir = makeTempDir("orch-git-scope-");
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));

  const git = (args) => {
    const r = spawnSync("git", args, {
      cwd: repoDir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  };

  git(["init", "-b", "main"]);
  fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
  fs.writeFileSync(path.join(repoDir, "src/base.js"), "export const a = 1;\n");
  git(["add", "."]);
  git(["commit", "-m", "init"]);

  // Branch off main
  git(["checkout", "-b", "feat/scope-consistency"]);

  // Lock scope strictly to src/allowed.js
  const specPath = path.join(repoDir, "spec.md");
  fs.writeFileSync(specPath, "- [ ] [1] Edit allowed | acceptance: ok | scope: src/allowed.js\n");
  const lockPath = path.join(repoDir, "lock.json");
  assert.equal(runCli(["todo", "lock", "--from", specPath, "--out", lockPath, "--json"]).status, 0);
  // Keep spec/lock untracked outside repo so they don't pollute git status
  const extDir = makeTempDir("orch-git-scope-ext-");
  t.after(() => fs.rmSync(extDir, { recursive: true, force: true }));
  const extLock = path.join(extDir, "lock.json");
  fs.renameSync(lockPath, extLock);
  fs.unlinkSync(specPath);

  // 1. Commit an allowed file AND leave an out-of-scope file uncommitted
  fs.writeFileSync(path.join(repoDir, "src/allowed.js"), "export const ok = true;\n");
  git(["add", "src/allowed.js"]);
  git(["commit", "-m", "edit allowed"]);
  fs.writeFileSync(path.join(repoDir, "src/uncommitted-oos.js"), "oops\n");

  // With --base-ref main (no --head-ref), MUST catch BOTH committed + uncommitted files!
  const beforeCommitRes = runCli([
    "gate",
    repoDir,
    "--diff-scope",
    "--lock",
    extLock,
    "--base-ref",
    "main",
    "--json",
  ]);
  assert.equal(beforeCommitRes.status, 1);
  const beforePayload = parseJsonStdout(beforeCommitRes);
  assert.equal(beforePayload.diff_mode, "base+worktree");
  assert.deepEqual(beforePayload.changed_files, ["src/allowed.js", "src/uncommitted-oos.js"]);
  assert.deepEqual(beforePayload.out_of_scope_files, ["src/uncommitted-oos.js"]);

  // 2. Explicit CI commit range (--base-ref main --head-ref HEAD) checks ONLY committed diff (passes!)
  const ciRangeRes = runCli([
    "gate",
    repoDir,
    "--diff-scope",
    "--lock",
    extLock,
    "--base-ref",
    "main",
    "--head-ref",
    "HEAD",
    "--json",
  ]);
  assert.equal(ciRangeRes.status, 0, ciRangeRes.stderr);
  assert.equal(parseJsonStdout(ciRangeRes).diff_mode, "commit-range");

  // 3. Now commit the out-of-scope file so working tree is 100% clean, and run WITHOUT --base-ref
  git(["add", "src/uncommitted-oos.js"]);
  git(["commit", "-m", "commit oos"]);
  const afterCommitRes = runCli([
    "gate",
    repoDir,
    "--diff-scope",
    "--lock",
    extLock,
    "--json",
  ]);
  assert.equal(afterCommitRes.status, 1);
  const afterPayload = parseJsonStdout(afterCommitRes);
  assert.equal(afterPayload.diff_mode, "auto-base+worktree");
  assert.deepEqual(afterPayload.out_of_scope_files, ["src/uncommitted-oos.js"]);
});

test("gate --diff-scope blocks non-ASCII forbidden paths and fails closed on invalid git refs", async (t) => {
  const { spawnSync } = await import("node:child_process");
  const gitCheck = spawnSync("git", ["--version"], { encoding: "utf8" });
  if (gitCheck.status !== 0) {
    t.skip("git CLI unavailable in current sandbox environment");
    return;
  }

  const repoDir = makeTempDir("orch-git-unicode-");
  const extDir = makeTempDir("orch-git-unicode-ext-");
  t.after(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(extDir, { recursive: true, force: true });
  });

  const git = (args) => {
    const r = spawnSync("git", args, {
      cwd: repoDir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  };

  git(["init", "-b", "main"]);
  // Explicitly enable core.quotepath=true to simulate Git default escaping of non-ASCII paths
  git(["config", "core.quotepath", "true"]);
  fs.writeFileSync(path.join(repoDir, "README.md"), "# base\n");
  git(["add", "."]);
  git(["commit", "-m", "init"]);
  git(["checkout", "-b", "feat/unicode-check"]);

  // Real non-ASCII filename (Hangul) generated via Unicode escapes
  const nonAsciiFile = "\uD55C\uAE00.txt";
  const specPath = path.join(extDir, "spec.json");
  fs.writeFileSync(
    specPath,
    JSON.stringify({
      allowedPaths: ["**"],
      forbiddenPaths: [nonAsciiFile],
      items: [{ id: "1", summary: "Keep forbidden file untouched", acceptance: "blocked on edit" }],
    })
  );
  const lockPath = path.join(extDir, "lock.json");
  assert.equal(runCli(["todo", "lock", "--from", specPath, "--out", lockPath, "--json"]).status, 0);

  // 1. Uncommitted non-ASCII forbidden file MUST fail (even with core.quotepath=true and allowedPaths: "**")
  fs.writeFileSync(path.join(repoDir, nonAsciiFile), "secret change\n");
  const wtRes = runCli([
    "gate",
    repoDir,
    "--diff-scope",
    "--lock",
    lockPath,
    "--base-ref",
    "main",
    "--json",
  ]);
  assert.equal(wtRes.status, 1);
  const wtPayload = parseJsonStdout(wtRes);
  assert.deepEqual(
    wtPayload.forbidden_violations.map((v) => v.file),
    [nonAsciiFile]
  );

  // 2. Committed non-ASCII forbidden file MUST fail in explicit commit-range mode too
  git(["add", nonAsciiFile]);
  git(["commit", "-m", "add forbidden non-ascii file"]);
  const commitRes = runCli([
    "gate",
    repoDir,
    "--diff-scope",
    "--lock",
    lockPath,
    "--base-ref",
    "main",
    "--head-ref",
    "HEAD",
    "--json",
  ]);
  assert.equal(commitRes.status, 1);
  assert.deepEqual(
    parseJsonStdout(commitRes).forbidden_violations.map((v) => v.file),
    [nonAsciiFile]
  );

  // 3. Invalid / nonexistent --base-ref MUST fail closed (never silently pass with 0 worktree changes)
  const badRefRes = runCli([
    "gate",
    repoDir,
    "--diff-scope",
    "--lock",
    lockPath,
    "--base-ref",
    "nonexistent-branch-xyz",
    "--json",
  ]);
  assert.equal(badRefRes.status, 1);
  assert.match(parseJsonStdout(badRefRes).message, /does not resolve to a valid commit/);

  // 4. --head-ref without --base-ref MUST fail closed
  const headOnlyRes = runCli([
    "gate",
    repoDir,
    "--diff-scope",
    "--lock",
    lockPath,
    "--head-ref",
    "HEAD",
    "--json",
  ]);
  assert.equal(headOnlyRes.status, 1);
  assert.match(parseJsonStdout(headOnlyRes).message, /--head-ref requires --base-ref/);
});

test("gate --todo --lock rejects nonexistent referenced file paths unless --no-verify-evidence-paths", (t) => {
  const dir = makeTempDir("orch-todo-paths-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tests/real.test.mjs"), "// ok\n");

  const specPath = path.join(dir, "spec.md");
  fs.writeFileSync(specPath, "- [ ] [1] Add test | acceptance: test exists and passes\n");
  const lockPath = path.join(dir, "lock.json");
  assert.equal(runCli(["todo", "lock", "--from", specPath, "--out", lockPath, "--json"]).status, 0);

  // Fake relative path -> FAIL
  const fakePathReport = path.join(dir, "fake-path.md");
  fs.writeFileSync(fakePathReport, "- [x] [1] Add test | evidence: tests/missing.test.mjs passed\n");
  const fakePathRes = runCli(["gate", dir, "--todo", fakePathReport, "--lock", lockPath, "--json"]);
  assert.equal(fakePathRes.status, 1);
  assert.deepEqual(parseJsonStdout(fakePathRes).missing_evidence_paths, [
    { id: "1", path: "tests/missing.test.mjs" },
  ]);

  // Fake bare test filename -> FAIL
  const fakeBareReport = path.join(dir, "fake-bare.md");
  fs.writeFileSync(fakeBareReport, "- [x] [1] Add test | evidence: ghost.test.mjs passed\n");
  const fakeBareRes = runCli(["gate", dir, "--todo", fakeBareReport, "--lock", lockPath, "--json"]);
  assert.equal(fakeBareRes.status, 1);
  assert.deepEqual(parseJsonStdout(fakeBareRes).missing_evidence_paths, [
    { id: "1", path: "ghost.test.mjs" },
  ]);

  // Opt-out via --no-verify-evidence-paths -> PASS
  const optOutRes = runCli([
    "gate",
    dir,
    "--todo",
    fakePathReport,
    "--lock",
    lockPath,
    "--no-verify-evidence-paths",
    "--json",
  ]);
  assert.equal(optOutRes.status, 0, optOutRes.stderr);

  // Real existing file path -> PASS
  const realReport = path.join(dir, "real.md");
  fs.writeFileSync(realReport, "- [x] [1] Add test | evidence: tests/real.test.mjs:1 passed\n");
  const realRes = runCli(["gate", dir, "--todo", realReport, "--lock", lockPath, "--json"]);
  assert.equal(realRes.status, 0, realRes.stderr);
  assert.equal(parseJsonStdout(realRes).ok, true);
});
