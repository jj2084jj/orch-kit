import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { makeTempDir, parseJsonStdout, runCli } from "./helpers.mjs";

function writeFakeGitHead(dir, sha, branch = "main") {
  const refFile = path.join(dir, ".git/refs/heads", branch);
  fs.mkdirSync(path.dirname(refFile), { recursive: true });
  fs.writeFileSync(path.join(dir, ".git/HEAD"), `ref: refs/heads/${branch}\n`);
  fs.writeFileSync(refFile, `${sha}\n`);
}

test("gate fails closed when project.config.json is missing", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  const res = runCli(["gate", projectDir, "--json"]);
  assert.equal(res.status, 1);
  const payload = parseJsonStdout(res);
  assert.equal(payload.ok, false);
  assert.match(payload.message, /project\.config\.json not found/);
});

test("gate fails closed when zero verification commands are configured", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  assert.equal(runCli(["init", projectDir, "--json"]).status, 0);
  fs.writeFileSync(
    path.join(projectDir, "project.config.json"),
    JSON.stringify({
      name: "empty-checks",
      stack: {
        app: {
          dir: ".",
          checkCommand: null,
          testCommand: null,
          lintCommand: null,
        },
      },
    })
  );

  const res = runCli(["gate", projectDir, "--json"]);
  assert.equal(res.status, 1);
  const payload = parseJsonStdout(res);
  assert.equal(payload.ok, false);
  assert.equal(payload.executed_count, 0);
});

test("gate executes legacy stack commands and reports pass or failure", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  assert.equal(runCli(["init", projectDir, "--json"]).status, 0);

  fs.writeFileSync(
    path.join(projectDir, "project.config.json"),
    JSON.stringify({
      name: "pass-checks",
      stack: {
        app: {
          dir: ".",
          checkCommand: "node -e \"process.exit(0)\"",
          testCommand: "node -e \"process.exit(0)\"",
        },
      },
    })
  );
  const passRes = runCli(["gate", projectDir, "--json"]);
  assert.equal(passRes.status, 0, passRes.stderr);
  const passPayload = parseJsonStdout(passRes);
  assert.equal(passPayload.ok, true);
  assert.equal(passPayload.executed_count, 2);

  fs.writeFileSync(
    path.join(projectDir, "project.config.json"),
    JSON.stringify({
      name: "fail-checks",
      stack: {
        app: {
          dir: ".",
          checkCommand: "node -e \"process.exit(1)\"",
        },
      },
    })
  );
  const failRes = runCli(["gate", projectDir, "--json"]);
  assert.equal(failRes.status, 1);
  const failPayload = parseJsonStdout(failRes);
  assert.equal(failPayload.ok, false);
  assert.equal(failPayload.failed.id, "app:check");
});

test("gate enforces required check IDs from external policy and writes commit-linked evidence", (t) => {
  const projectDir = makeTempDir("orch-proj-");
  const externalDir = makeTempDir("orch-policy-");
  t.after(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(externalDir, { recursive: true, force: true });
  });

  const fakeSha = "a1ed96e000000000000000000000000000000001";
  writeFakeGitHead(projectDir, fakeSha, "feat/checks");
  fs.mkdirSync(path.join(projectDir, "web"), { recursive: true });
  fs.mkdirSync(path.join(projectDir, "rules"), { recursive: true });

  const policyPath = path.join(externalDir, "gate-policy.json");
  fs.writeFileSync(
    policyPath,
    JSON.stringify({
      schemaVersion: 1,
      requiredChecks: ["web:typecheck", "web:test", "rules:test"],
      pinnedCommands: {
        "web:typecheck": { dir: "web", command: "node -e \"process.exit(0)\"" },
        "web:test": { dir: "web", command: "node -e \"process.exit(0)\"" },
        "rules:test": { dir: "rules", command: "node -e \"process.exit(0)\"" },
      },
    })
  );

  // Case 1: Missing one required check (rules:test) -> must fail
  fs.writeFileSync(
    path.join(projectDir, "project.config.json"),
    JSON.stringify({
      name: "claby-like",
      checks: {
        "web:typecheck": { dir: "web", command: "node -e \"process.exit(0)\"" },
        "web:test": { dir: "web", command: "node -e \"process.exit(0)\"" },
      },
    })
  );

  const missingEvPath = path.join(projectDir, "ev-missing.json");
  const missingRes = runCli([
    "gate",
    projectDir,
    "--policy",
    policyPath,
    "--evidence",
    missingEvPath,
    "--json",
  ]);
  assert.equal(missingRes.status, 1);
  const missingPayload = parseJsonStdout(missingRes);
  assert.equal(missingPayload.ok, false);
  assert.deepEqual(missingPayload.missing_required_checks, ["rules:test"]);

  const missingEv = JSON.parse(fs.readFileSync(missingEvPath, "utf8"));
  assert.equal(missingEv.ok, false);
  assert.equal(missingEv.commit.sha, fakeSha);
  assert.equal(missingEv.commit.branch, "feat/checks");
  assert.deepEqual(missingEv.missingRequiredChecks, ["rules:test"]);

  // Case 2: Tampered command (node --version instead of pinned test command) -> must fail
  fs.writeFileSync(
    path.join(projectDir, "project.config.json"),
    JSON.stringify({
      name: "claby-like",
      checks: {
        "web:typecheck": { dir: "web", command: "node -e \"process.exit(0)\"" },
        "web:test": { dir: "web", command: "node --version" },
        "rules:test": { dir: "rules", command: "node -e \"process.exit(0)\"" },
      },
    })
  );

  const tamperedRes = runCli(["gate", projectDir, "--policy", policyPath, "--json"]);
  assert.equal(tamperedRes.status, 1);
  const tamperedPayload = parseJsonStdout(tamperedRes);
  assert.equal(tamperedPayload.ok, false);
  assert.equal(tamperedPayload.policy_mismatches.length, 1);
  assert.equal(tamperedPayload.policy_mismatches[0].id, "web:test");

  // Case 3: All 3 required checks match policy and pass -> PASS + valid evidence
  fs.writeFileSync(
    path.join(projectDir, "project.config.json"),
    JSON.stringify({
      name: "claby-like",
      checks: {
        "web:typecheck": { dir: "web", command: "node -e \"process.exit(0)\"" },
        "web:test": { dir: "web", command: "node -e \"process.exit(0)\"" },
        "rules:test": { dir: "rules", command: "node -e \"process.exit(0)\"" },
      },
    })
  );

  const passEvPath = path.join(projectDir, "ev-pass.json");
  const passRes = runCli([
    "gate",
    projectDir,
    "--policy",
    policyPath,
    "--evidence",
    passEvPath,
    "--json",
  ]);
  assert.equal(passRes.status, 0, passRes.stderr);
  const passPayload = parseJsonStdout(passRes);
  assert.equal(passPayload.ok, true);
  assert.equal(passPayload.executed_count, 3);

  const passEv = JSON.parse(fs.readFileSync(passEvPath, "utf8"));
  assert.equal(passEv.ok, true);
  assert.equal(passEv.commit.sha, fakeSha);
  assert.ok(passEv.policy.sha256);
  assert.equal(passEv.checks["web:typecheck"].status, "pass");
  assert.equal(passEv.checks["web:test"].status, "pass");
  assert.equal(passEv.checks["rules:test"].status, "pass");
});

test("gate --require enforces required check IDs from CLI without a policy file", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(projectDir, "project.config.json"),
    JSON.stringify({
      name: "cli-require",
      checks: {
        "web:typecheck": "node -e \"process.exit(0)\"",
      },
    })
  );

  const failRes = runCli([
    "gate",
    projectDir,
    "--require",
    "web:typecheck,web:test",
    "--json",
  ]);
  assert.equal(failRes.status, 1);
  const payload = parseJsonStdout(failRes);
  assert.deepEqual(payload.missing_required_checks, ["web:test"]);
});

test("gate --verify-evidence merges parallel job artifacts and enforces policy and commit SHA", (t) => {
  const projectDir = makeTempDir("orch-proj-");
  const externalDir = makeTempDir("orch-policy-");
  t.after(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(externalDir, { recursive: true, force: true });
  });

  const commitSha = "1111111111111111111111111111111111111111";
  const staleSha = "2222222222222222222222222222222222222222";
  const policyPath = path.join(externalDir, "policy.json");
  fs.writeFileSync(
    policyPath,
    JSON.stringify({
      schemaVersion: 1,
      requiredChecks: ["web:typecheck", "web:test", "rules:test"],
      pinnedCommands: {
        "web:typecheck": "node -e \"process.exit(0)\"",
        "web:test": "node -e \"process.exit(0)\"",
        "rules:test": "node -e \"process.exit(0)\"",
      },
    })
  );

  fs.writeFileSync(
    path.join(projectDir, "project.config.json"),
    JSON.stringify({
      name: "parallel-ci",
      checks: {
        "web:typecheck": "node -e \"process.exit(0)\"",
        "web:test": "node -e \"process.exit(0)\"",
        "rules:test": "node -e \"process.exit(0)\"",
      },
    })
  );

  const evWeb = path.join(externalDir, "ev-web.json");
  const evRules = path.join(externalDir, "ev-rules.json");
  const evRulesStale = path.join(externalDir, "ev-rules-stale.json");

  // Simulate two separate CI jobs producing partial evidence for the same commit
  assert.equal(
    runCli([
      "gate",
      projectDir,
      "--check",
      "web:typecheck,web:test",
      "--commit",
      commitSha,
      "--evidence",
      evWeb,
      "--json",
    ]).status,
    0
  );
  assert.equal(
    runCli([
      "gate",
      projectDir,
      "--check",
      "rules:test",
      "--commit",
      commitSha,
      "--evidence",
      evRules,
      "--json",
    ]).status,
    0
  );
  assert.equal(
    runCli([
      "gate",
      projectDir,
      "--check",
      "rules:test",
      "--commit",
      staleSha,
      "--evidence",
      evRulesStale,
      "--json",
    ]).status,
    0
  );

  // Merged evidence with all 3 required checks and matching commit -> PASS
  const okRes = runCli([
    "gate",
    projectDir,
    "--verify-evidence",
    `${evWeb},${evRules}`,
    "--policy",
    policyPath,
    "--commit",
    commitSha,
    "--json",
  ]);
  assert.equal(okRes.status, 0, okRes.stderr);
  const okPayload = parseJsonStdout(okRes);
  assert.equal(okPayload.ok, true);
  assert.equal(okPayload.commit, commitSha);
  assert.equal(okPayload.verified_checks.length, 3);

  // Missing one job's evidence -> FAIL
  const missingRes = runCli([
    "gate",
    projectDir,
    "--verify-evidence",
    evWeb,
    "--policy",
    policyPath,
    "--commit",
    commitSha,
    "--json",
  ]);
  assert.equal(missingRes.status, 1);
  assert.deepEqual(parseJsonStdout(missingRes).missing_required_checks, ["rules:test"]);

  // Stale commit SHA on one evidence file -> FAIL
  const staleRes = runCli([
    "gate",
    projectDir,
    "--verify-evidence",
    `${evWeb},${evRulesStale}`,
    "--policy",
    policyPath,
    "--commit",
    commitSha,
    "--json",
  ]);
  assert.equal(staleRes.status, 1);
  assert.equal(parseJsonStdout(staleRes).commit_mismatches.length, 1);

  // Mixed commits without --commit flag -> FAIL
  const mixedRes = runCli([
    "gate",
    projectDir,
    "--verify-evidence",
    `${evWeb},${evRulesStale}`,
    "--policy",
    policyPath,
    "--json",
  ]);
  assert.equal(mixedRes.status, 1);
  assert.equal(parseJsonStdout(mixedRes).ok, false);

  // Tampered evidence JSON (command changed to node --version) -> FAIL
  const tamperedEvPath = path.join(externalDir, "ev-tampered.json");
  const tamperedEv = JSON.parse(fs.readFileSync(evRules, "utf8"));
  tamperedEv.checks["rules:test"].command = "node --version";
  fs.writeFileSync(tamperedEvPath, JSON.stringify(tamperedEv));

  const tamperRes = runCli([
    "gate",
    projectDir,
    "--verify-evidence",
    `${evWeb},${tamperedEvPath}`,
    "--policy",
    policyPath,
    "--commit",
    commitSha,
    "--json",
  ]);
  assert.equal(tamperRes.status, 1);
  assert.equal(parseJsonStdout(tamperRes).policy_mismatches[0].id, "rules:test");

  // Fail-closed if no required checks are specified anywhere
  const emptyDir = makeTempDir("orch-empty-");
  t.after(() => fs.rmSync(emptyDir, { recursive: true, force: true }));
  const noReqRes = runCli([
    "gate",
    emptyDir,
    "--verify-evidence",
    evWeb,
    "--json",
  ]);
  assert.equal(noReqRes.status, 1);
  assert.match(parseJsonStdout(noReqRes).message, /No required check IDs/);
});

test("gate --todo validates checklist completion states", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  const missingRes = runCli(["gate", "--todo", path.join(projectDir, "missing.md"), "--json"]);
  assert.equal(missingRes.status, 1);

  const emptyPath = path.join(projectDir, "empty.md");
  fs.writeFileSync(emptyPath, "# Just a heading\n");
  const emptyRes = runCli(["gate", "--todo", emptyPath, "--json"]);
  assert.equal(emptyRes.status, 1);

  const pendingPath = path.join(projectDir, "pending.md");
  fs.writeFileSync(pendingPath, "- [x] Done item\n- [ ] Pending item\n");
  const pendingRes = runCli(["gate", "--todo", pendingPath, "--json"]);
  assert.equal(pendingRes.status, 1);
  const pendingPayload = parseJsonStdout(pendingRes);
  assert.equal(pendingPayload.unchecked.length, 1);

  const donePath = path.join(projectDir, "done.md");
  fs.writeFileSync(donePath, "- [x] Item 1\n- [X] Item 2\n");
  const doneRes = runCli(["gate", "--todo", donePath, "--json"]);
  assert.equal(doneRes.status, 0, doneRes.stderr);
  const donePayload = parseJsonStdout(doneRes);
  assert.equal(donePayload.ok, true);
  assert.equal(donePayload.checked_count, 2);
});

test("gate --snapshot and --verify-readonly detect workspace modifications", (t) => {
  const projectDir = makeTempDir();
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));

  const sampleFile = path.join(projectDir, "app.txt");
  fs.writeFileSync(sampleFile, "original content\n");

  const snapRes = runCli(["gate", "--snapshot", projectDir, "--json"]);
  assert.equal(snapRes.status, 0, snapRes.stderr);

  const cleanRes = runCli(["gate", "--verify-readonly", projectDir, "--json"]);
  assert.equal(cleanRes.status, 0, cleanRes.stderr);
  assert.deepEqual(parseJsonStdout(cleanRes).modified, []);

  fs.writeFileSync(sampleFile, "mutated content\n");
  const dirtyRes = runCli(["gate", "--verify-readonly", projectDir, "--json"]);
  assert.equal(dirtyRes.status, 1);
  const dirtyPayload = parseJsonStdout(dirtyRes);
  assert.equal(dirtyPayload.ok, false);
  assert.deepEqual(dirtyPayload.modified, ["app.txt"]);
});

test("validate command passes against repository", () => {
  const res = runCli(["validate"]);
  assert.equal(res.status, 0, res.stderr);
});


test("gate signs evidence with HMAC-SHA256 and --verify-evidence --require-signature rejects tampering", (t) => {
  const projectDir = makeTempDir("orch-sign-proj-");
  const externalDir = makeTempDir("orch-sign-ext-");
  t.after(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(externalDir, { recursive: true, force: true });
  });

  const commitSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const policyPath = path.join(externalDir, "policy.json");
  fs.writeFileSync(
    policyPath,
    JSON.stringify({
      schemaVersion: 1,
      requiredChecks: ["app:test"],
      pinnedCommands: { "app:test": "node -e \"process.exit(0)\"" },
    })
  );
  fs.writeFileSync(
    path.join(projectDir, "project.config.json"),
    JSON.stringify({
      name: "signed-proj",
      checks: { "app:test": "node -e \"process.exit(0)\"" },
    })
  );

  const evPath = path.join(externalDir, "signed-ev.json");
  const unsignedEvPath = path.join(externalDir, "unsigned-ev.json");

  // Missing signing key env var fails closed
  const missingKeyRes = runCli([
    "gate",
    projectDir,
    "--policy",
    policyPath,
    "--evidence",
    evPath,
    "--sign-key-env",
    "ORCH_KIT_MISSING_TEST_KEY",
    "--json",
  ]);
  assert.equal(missingKeyRes.status, 1);
  assert.match(parseJsonStdout(missingKeyRes).message, /not set or empty/);

  // Sign with valid secret env var
  const signEnv = { ORCH_KIT_SIGNING_KEY: "super-secret-ci-hmac-key" };
  const signRes = runCli(
    [
      "gate",
      projectDir,
      "--policy",
      policyPath,
      "--commit",
      commitSha,
      "--evidence",
      evPath,
      "--sign-key-env",
      "ORCH_KIT_SIGNING_KEY",
      "--json",
    ],
    undefined,
    signEnv
  );
  assert.equal(signRes.status, 0, signRes.stderr);
  assert.equal(parseJsonStdout(signRes).signed, true);

  const signedEv = JSON.parse(fs.readFileSync(evPath, "utf8"));
  assert.equal(signedEv.signature.algorithm, "hmac-sha256");
  assert.match(signedEv.signature.digest, /^[a-f0-9]{64}$/);

  // Verification with matching key succeeds
  const verifyOk = runCli(
    [
      "gate",
      projectDir,
      "--verify-evidence",
      evPath,
      "--policy",
      policyPath,
      "--commit",
      commitSha,
      "--require-signature",
      "--json",
    ],
    undefined,
    signEnv
  );
  assert.equal(verifyOk.status, 0, verifyOk.stderr);
  assert.equal(parseJsonStdout(verifyOk).signature_verified, true);

  // Verification with wrong key fails
  const wrongKey = runCli(
    [
      "gate",
      projectDir,
      "--verify-evidence",
      evPath,
      "--policy",
      policyPath,
      "--commit",
      commitSha,
      "--require-signature",
      "--json",
    ],
    undefined,
    { ORCH_KIT_SIGNING_KEY: "wrong-key" }
  );
  assert.equal(wrongKey.status, 1);
  assert.equal(parseJsonStdout(wrongKey).signature_failures[0].reason, "digest_mismatch");

  // Tampering with 1 field inside signed evidence fails signature check
  const tamperedPath = path.join(externalDir, "tampered-signed-ev.json");
  const tamperedObj = JSON.parse(fs.readFileSync(evPath, "utf8"));
  tamperedObj.checks["app:test"].durationMs += 1;
  fs.writeFileSync(tamperedPath, JSON.stringify(tamperedObj, null, 2));

  const tamperVerify = runCli(
    [
      "gate",
      projectDir,
      "--verify-evidence",
      tamperedPath,
      "--policy",
      policyPath,
      "--commit",
      commitSha,
      "--require-signature",
      "--json",
    ],
    undefined,
    signEnv
  );
  assert.equal(tamperVerify.status, 1);
  assert.equal(parseJsonStdout(tamperVerify).signature_failures[0].reason, "digest_mismatch");

  // Unsigned evidence rejected when --require-signature is set
  assert.equal(
    runCli([
      "gate",
      projectDir,
      "--policy",
      policyPath,
      "--commit",
      commitSha,
      "--evidence",
      unsignedEvPath,
      "--json",
    ]).status,
    0
  );
  const unsignedVerify = runCli(
    [
      "gate",
      projectDir,
      "--verify-evidence",
      unsignedEvPath,
      "--policy",
      policyPath,
      "--commit",
      commitSha,
      "--require-signature",
      "--json",
    ],
    undefined,
    signEnv
  );
  assert.equal(unsignedVerify.status, 1);
  assert.equal(parseJsonStdout(unsignedVerify).signature_failures[0].reason, "missing_signature");
});

test("gate strips signing keys from child check env and supports separate --sign-evidence", (t) => {
  const projectDir = makeTempDir("orch-gate-signsep-");
  const externalDir = makeTempDir("orch-gate-signsep-ext-");
  t.after(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(externalDir, { recursive: true, force: true });
  });

  // Child command fails if ORCH_KIT_SIGNING_KEY or CUSTOM_SIGN_KEY leaks into child env
  const checkCmd =
    "node -e \"if (process.env.ORCH_KIT_SIGNING_KEY || process.env.CUSTOM_SIGN_KEY) process.exit(42); process.exit(0)\"";
  fs.writeFileSync(
    path.join(projectDir, "project.config.json"),
    JSON.stringify({
      name: "sign-boundary-app",
      checks: { "app:test": checkCmd },
    })
  );

  const policyPath = path.join(externalDir, "gate-policy.json");
  fs.writeFileSync(
    policyPath,
    JSON.stringify({
      schemaVersion: 1,
      requiredChecks: ["app:test"],
      pinnedCommands: { "app:test": checkCmd },
    })
  );

  const commitSha = "fedcba9876543210fedcba9876543210fedcba98";
  const evPath = path.join(externalDir, "ev.json");
  const customEnv = {
    ORCH_KIT_SIGNING_KEY: "top-secret-default",
    CUSTOM_SIGN_KEY: "top-secret-custom",
  };

  // 1. Even if signing env vars are present during gate execution, child check NEVER sees them
  const runWithKey = runCli(
    [
      "gate",
      projectDir,
      "--policy",
      policyPath,
      "--commit",
      commitSha,
      "--evidence",
      evPath,
      "--sign-key-env",
      "CUSTOM_SIGN_KEY",
      "--json",
    ],
    undefined,
    customEnv
  );
  assert.equal(runWithKey.status, 0, runWithKey.stderr);
  assert.equal(parseJsonStdout(runWithKey).signed, true);

  // 2. Clean two-phase workflow: execute unsigned without secret -> sign separately -> verify with --require-signature
  const unsignedEv = path.join(externalDir, "unsigned-ev.json");
  const execRes = runCli([
    "gate",
    projectDir,
    "--policy",
    policyPath,
    "--commit",
    commitSha,
    "--evidence",
    unsignedEv,
    "--json",
  ]);
  assert.equal(execRes.status, 0, execRes.stderr);
  assert.equal(parseJsonStdout(execRes).signed, false);

  const signRes = runCli(
    [
      "gate",
      projectDir,
      "--sign-evidence",
      unsignedEv,
      "--policy",
      policyPath,
      "--commit",
      commitSha,
      "--sign-key-env",
      "CUSTOM_SIGN_KEY",
      "--json",
    ],
    undefined,
    { CUSTOM_SIGN_KEY: "post-exec-secret" }
  );
  assert.equal(signRes.status, 0, signRes.stderr);
  assert.equal(parseJsonStdout(signRes).signature_algorithm, "hmac-sha256");

  const verifySigned = runCli(
    [
      "gate",
      projectDir,
      "--verify-evidence",
      unsignedEv,
      "--policy",
      policyPath,
      "--commit",
      commitSha,
      "--require-signature",
      "--sign-key-env",
      "CUSTOM_SIGN_KEY",
      "--json",
    ],
    undefined,
    { CUSTOM_SIGN_KEY: "post-exec-secret" }
  );
  assert.equal(verifySigned.status, 0, verifySigned.stderr);
  assert.equal(parseJsonStdout(verifySigned).signature_verified, true);

  // 3. --sign-evidence refuses to sign failed evidence (ok: false)
  const failedEv = path.join(externalDir, "failed-ev.json");
  fs.writeFileSync(
    failedEv,
    JSON.stringify({
      schemaVersion: 1,
      ok: false,
      commit: { sha: commitSha },
      checks: { "app:test": { id: "app:test", status: "fail", exitCode: 1 } },
    })
  );
  const refuseSign = runCli(
    [
      "gate",
      projectDir,
      "--sign-evidence",
      failedEv,
      "--sign-key-env",
      "CUSTOM_SIGN_KEY",
      "--json",
    ],
    undefined,
    { CUSTOM_SIGN_KEY: "post-exec-secret" }
  );
  assert.equal(refuseSign.status, 1);
  assert.match(parseJsonStdout(refuseSign).message, /Refusing to sign failed/);
});
