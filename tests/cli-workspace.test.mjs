import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { makeTempDir, parseJsonStdout, runCli } from "./helpers.mjs";

test("verify-env prepare-ro enforces OS-level read-only permissions and cleanup removes locked tree", (t) => {
  const srcDir = makeTempDir("orch-ro-src-");
  const roDir = path.join(makeTempDir("orch-ro-parent-"), "view");
  t.after(() => {
    fs.rmSync(srcDir, { recursive: true, force: true });
    runCli(["verify-env", "cleanup", roDir, "--json"]);
    fs.rmSync(path.dirname(roDir), { recursive: true, force: true });
  });

  fs.mkdirSync(path.join(srcDir, "src"), { recursive: true });
  fs.writeFileSync(path.join(srcDir, "src/app.txt"), "hello readonly\n");

  const prepRes = runCli(["verify-env", "prepare-ro", srcDir, "--out", roDir, "--json"]);
  assert.equal(prepRes.status, 0, prepRes.stderr);
  const prepPayload = parseJsonStdout(prepRes);
  assert.equal(prepPayload.ok, true);
  assert.equal(prepPayload.readonly_dir, roDir);

  // Reading succeeds
  assert.equal(fs.readFileSync(path.join(roDir, "src/app.txt"), "utf8"), "hello readonly\n");

  // Writing, creating, and deleting are denied by the OS (when non-root)
  if (prepPayload.os_enforced) {
    assert.throws(
      () => fs.writeFileSync(path.join(roDir, "src/app.txt"), "mutated"),
      (err) => err && ["EACCES", "EPERM"].includes(err.code)
    );
    assert.throws(
      () => fs.writeFileSync(path.join(roDir, "src/new-file.txt"), "created"),
      (err) => err && ["EACCES", "EPERM"].includes(err.code)
    );
    assert.throws(
      () => fs.unlinkSync(path.join(roDir, "src/app.txt")),
      (err) => err && ["EACCES", "EPERM"].includes(err.code)
    );
  }

  // Cleanup restores permissions and removes the locked directory
  const cleanRes = runCli(["verify-env", "cleanup", roDir, "--json"]);
  assert.equal(cleanRes.status, 0, cleanRes.stderr);
  assert.equal(fs.existsSync(roDir), false);
  // Original source untouched
  assert.equal(fs.readFileSync(path.join(srcDir, "src/app.txt"), "utf8"), "hello readonly\n");
});

test("verify-env run-ro allows read-only review commands and denies write attempts", (t) => {
  const srcDir = makeTempDir("orch-runro-src-");
  t.after(() => fs.rmSync(srcDir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(srcDir, "src"), { recursive: true });
  fs.writeFileSync(path.join(srcDir, "src/app.txt"), "verified-source\n");

  // Read-only command succeeds
  const readRes = runCli([
    "verify-env",
    "run-ro",
    srcDir,
    "--cmd",
    "node -e \"process.stdout.write(require('fs').readFileSync('src/app.txt','utf8').trim())\"",
    "--json",
  ]);
  assert.equal(readRes.status, 0, readRes.stderr);
  const readPayload = parseJsonStdout(readRes);
  assert.equal(readPayload.ok, true);
  assert.equal(readPayload.stdout, "verified-source");

  // Write attempt inside run-ro fails at OS level and leaves source untouched
  const writeRes = runCli([
    "verify-env",
    "run-ro",
    srcDir,
    "--cmd",
    "node -e \"require('fs').writeFileSync('src/app.txt','tampered')\"",
    "--json",
  ]);
  const writePayload = parseJsonStdout(writeRes);
  if (writePayload.os_enforced) {
    assert.notEqual(writeRes.status, 0);
    assert.equal(writePayload.ok, false);
    assert.match(writePayload.stderr, /EACCES|EPERM/);
  }
  assert.equal(fs.readFileSync(path.join(srcDir, "src/app.txt"), "utf8"), "verified-source\n");
});

test("gate --workdir creates build artifacts in separate writable dir while source passes change audit", (t) => {
  const srcDir = makeTempDir("orch-build-src-");
  const buildDir = path.join(makeTempDir("orch-build-out-"), "workdir");
  const evDir = makeTempDir("orch-build-ev-");
  t.after(() => {
    fs.rmSync(srcDir, { recursive: true, force: true });
    fs.rmSync(path.dirname(buildDir), { recursive: true, force: true });
    fs.rmSync(evDir, { recursive: true, force: true });
  });

  // Setup source repo with fake git HEAD and a check command that writes build artifacts
  const refsDir = path.join(srcDir, ".git/refs/heads");
  fs.mkdirSync(refsDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, ".git/HEAD"), "ref: refs/heads/main\n");
  const commitSha = "9999999999999999999999999999999999999999";
  fs.writeFileSync(path.join(refsDir, "main"), `${commitSha}\n`);

  fs.writeFileSync(path.join(srcDir, "index.js"), "console.log('ok');\n");
  fs.writeFileSync(
    path.join(srcDir, "project.config.json"),
    JSON.stringify({
      name: "artifact-producer",
      checks: {
        "app:build":
          "node -e \"const fs=require('fs'); fs.mkdirSync('reports',{recursive:true}); fs.writeFileSync('build-output.txt','built'); fs.writeFileSync('reports/junit.xml','<ok/>');\"",
      },
      gate: { requiredChecks: ["app:build"] },
    })
  );

  // 1. Save source snapshot BEFORE running isolated build
  const snapRes = runCli(["gate", "--snapshot", srcDir, "--json"]);
  assert.equal(snapRes.status, 0, snapRes.stderr);

  // 2. Run gate in separate writable build directory
  const evPath = path.join(evDir, "evidence.json");
  const gateRes = runCli([
    "gate",
    srcDir,
    "--workdir",
    buildDir,
    "--evidence",
    evPath,
    "--json",
  ]);
  assert.equal(gateRes.status, 0, gateRes.stderr);
  const gatePayload = parseJsonStdout(gateRes);
  assert.equal(gatePayload.ok, true);
  assert.equal(gatePayload.isolated, true);
  assert.equal(gatePayload.build_workdir, buildDir);

  // 3. Build artifacts exist inside separate buildDir, NOT in srcDir
  assert.equal(fs.readFileSync(path.join(buildDir, "build-output.txt"), "utf8"), "built");
  assert.equal(fs.readFileSync(path.join(buildDir, "reports/junit.xml"), "utf8"), "<ok/>");
  assert.equal(fs.existsSync(path.join(srcDir, "build-output.txt")), false);
  assert.equal(fs.existsSync(path.join(srcDir, "reports/junit.xml")), false);

  // 4. Evidence records commit SHA from srcDir + isolated execution metadata
  const ev = JSON.parse(fs.readFileSync(evPath, "utf8"));
  assert.equal(ev.ok, true);
  assert.equal(ev.commit.sha, commitSha);
  assert.equal(ev.executionEnvironment.isolated, true);
  assert.equal(ev.executionEnvironment.buildWorkdir, buildDir);

  // 5. Post-hoc change audit on source directory passes with 0 changes
  const auditRes = runCli(["gate", "--audit-changes", srcDir, "--json"]);
  assert.equal(auditRes.status, 0, auditRes.stderr);
  const auditPayload = parseJsonStdout(auditRes);
  assert.equal(auditPayload.ok, true);
  assert.deepEqual(auditPayload.modified, []);
  assert.equal(auditPayload.audit_scope.enforcement, "post-hoc-audit");
});

test("gate --isolated cleans up temporary workdir and --workdir rejects in-place source path", (t) => {
  const srcDir = makeTempDir("orch-iso-src-");
  t.after(() => fs.rmSync(srcDir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(srcDir, "project.config.json"),
    JSON.stringify({
      name: "iso-test",
      checks: {
        "app:test": "node -e \"require('fs').writeFileSync('temp-artifact.log','hi')\"",
      },
    })
  );

  const isoRes = runCli(["gate", srcDir, "--isolated", "--json"]);
  assert.equal(isoRes.status, 0, isoRes.stderr);
  const isoPayload = parseJsonStdout(isoRes);
  assert.equal(isoPayload.ok, true);
  assert.equal(isoPayload.isolated, true);
  assert.equal(isoPayload.build_workdir, undefined);
  assert.equal(fs.existsSync(path.join(srcDir, "temp-artifact.log")), false);

  // Passing --workdir equal to sourceDir must fail closed
  const sameDirRes = runCli(["gate", srcDir, "--workdir", srcDir, "--json"]);
  assert.equal(sameDirRes.status, 1);
  assert.match(parseJsonStdout(sameDirRes).message, /must be separate/);
});

test("gate --audit-changes distinguishes added, changed, and deleted files", (t) => {
  const srcDir = makeTempDir("orch-audit-src-");
  t.after(() => fs.rmSync(srcDir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(srcDir, "keep.txt"), "v1\n");
  fs.writeFileSync(path.join(srcDir, "remove.txt"), "bye\n");

  assert.equal(runCli(["gate", "--snapshot", srcDir, "--json"]).status, 0);

  fs.writeFileSync(path.join(srcDir, "keep.txt"), "v2\n");
  fs.unlinkSync(path.join(srcDir, "remove.txt"));
  fs.writeFileSync(path.join(srcDir, "added.txt"), "new\n");

  const auditRes = runCli(["gate", "--audit-changes", srcDir, "--json"]);
  assert.equal(auditRes.status, 1);
  const payload = parseJsonStdout(auditRes);
  assert.equal(payload.ok, false);
  assert.deepEqual(payload.added, ["added.txt"]);
  assert.deepEqual(payload.changed, ["keep.txt"]);
  assert.deepEqual(payload.deleted, ["remove.txt"]);
});


test("gate --workdir skips heavy build/cache directories (target, .next, .venv) while copying source", (t) => {
  const srcDir = makeTempDir("orch-heavy-src-");
  const buildDir = path.join(makeTempDir("orch-heavy-out-"), "workdir");
  t.after(() => {
    fs.rmSync(srcDir, { recursive: true, force: true });
    fs.rmSync(path.dirname(buildDir), { recursive: true, force: true });
  });

  // Create normal source + heavy build/cache folders at root and nested monorepo depth
  fs.mkdirSync(path.join(srcDir, "src"), { recursive: true });
  fs.writeFileSync(path.join(srcDir, "src/main.js"), "export const ok = true;\n");
  fs.mkdirSync(path.join(srcDir, "target/debug"), { recursive: true });
  fs.writeFileSync(path.join(srcDir, "target/debug/huge.bin"), "rust-cache");
  fs.mkdirSync(path.join(srcDir, "apps/web/.next"), { recursive: true });
  fs.writeFileSync(path.join(srcDir, "apps/web/.next/cache.bin"), "next-cache");
  fs.mkdirSync(path.join(srcDir, "services/api/.venv"), { recursive: true });
  fs.writeFileSync(path.join(srcDir, "services/api/.venv/py.bin"), "venv-cache");

  fs.writeFileSync(
    path.join(srcDir, "project.config.json"),
    JSON.stringify({
      name: "monorepo-heavy",
      checks: {
        "app:check": "node -e \"process.exit(0)\"",
      },
    })
  );

  const res = runCli(["gate", srcDir, "--workdir", buildDir, "--json"]);
  assert.equal(res.status, 0, res.stderr);
  const payload = parseJsonStdout(res);
  assert.equal(payload.ok, true);
  assert.deepEqual(payload.skipped_heavy_dirs, [
    "apps/web/.next",
    "services/api/.venv",
    "target",
  ]);

  // Normal source copied; heavy cache dirs skipped
  assert.ok(fs.existsSync(path.join(buildDir, "src/main.js")));
  assert.equal(fs.existsSync(path.join(buildDir, "target")), false);
  assert.equal(fs.existsSync(path.join(buildDir, "apps/web/.next")), false);
  assert.equal(fs.existsSync(path.join(buildDir, "services/api/.venv")), false);
});


test("gate --workdir and verify-env refuse non-empty user dirs, source ancestors, and unmarked cleanup targets", (t) => {
  const parentDir = makeTempDir("orch-safe-parent-");
  const srcDir = path.join(parentDir, "repo");
  const nonEmptyWorkdir = path.join(parentDir, "existing-user-data");
  const emptyWorkdir = path.join(parentDir, "empty-workdir");
  t.after(() => fs.rmSync(parentDir, { recursive: true, force: true }));

  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(nonEmptyWorkdir, { recursive: true });
  fs.mkdirSync(emptyWorkdir, { recursive: true });
  fs.writeFileSync(path.join(nonEmptyWorkdir, "important.txt"), "do not delete\n");
  fs.writeFileSync(
    path.join(srcDir, "project.config.json"),
    JSON.stringify({
      name: "safe-workdir-test",
      checks: { "app:ok": "node -e \"process.exit(0)\"" },
    })
  );

  // 1. Non-empty --workdir MUST fail closed and preserve user files
  const nonEmptyRes = runCli(["gate", srcDir, "--workdir", nonEmptyWorkdir, "--json"]);
  assert.equal(nonEmptyRes.status, 1);
  assert.match(parseJsonStdout(nonEmptyRes).message, /not empty/i);
  assert.equal(
    fs.readFileSync(path.join(nonEmptyWorkdir, "important.txt"), "utf8"),
    "do not delete\n"
  );

  // 2. Parent/ancestor of sourceDir as --workdir MUST fail closed and preserve everything
  const parentRes = runCli(["gate", srcDir, "--workdir", parentDir, "--json"]);
  assert.equal(parentRes.status, 1);
  assert.match(parseJsonStdout(parentRes).message, /parent or ancestor/i);
  assert.ok(fs.existsSync(path.join(srcDir, "project.config.json")));

  // 3. prepare-ro --out pointing to non-empty user dir MUST fail closed and preserve files
  const roNonEmptyRes = runCli(["verify-env", "prepare-ro", srcDir, "--out", nonEmptyWorkdir, "--json"]);
  assert.equal(roNonEmptyRes.status, 1);
  assert.match(parseJsonStdout(roNonEmptyRes).message, /not empty/i);
  assert.equal(
    fs.readFileSync(path.join(nonEmptyWorkdir, "important.txt"), "utf8"),
    "do not delete\n"
  );

  // 4. verify-env cleanup on a directory without .orch-kit-ro-view marker MUST refuse deletion
  const badCleanupRes = runCli(["verify-env", "cleanup", nonEmptyWorkdir, "--json"]);
  assert.equal(badCleanupRes.status, 1);
  assert.match(parseJsonStdout(badCleanupRes).message, /marker/i);
  assert.equal(
    fs.readFileSync(path.join(nonEmptyWorkdir, "important.txt"), "utf8"),
    "do not delete\n"
  );

  // 5. Existing EMPTY --workdir succeeds cleanly
  const emptyRes = runCli(["gate", srcDir, "--workdir", emptyWorkdir, "--json"]);
  assert.equal(emptyRes.status, 0, emptyRes.stderr);
  assert.equal(parseJsonStdout(emptyRes).ok, true);
});

test("gate --workdir --no-symlink-node-modules avoids linking source node_modules", (t) => {
  const srcDir = makeTempDir("orch-nosym-src-");
  const buildDir = path.join(makeTempDir("orch-nosym-out-"), "work");
  t.after(() => {
    fs.rmSync(srcDir, { recursive: true, force: true });
    fs.rmSync(path.dirname(buildDir), { recursive: true, force: true });
  });

  fs.mkdirSync(path.join(srcDir, "node_modules/fake-pkg"), { recursive: true });
  fs.writeFileSync(path.join(srcDir, "node_modules/fake-pkg/index.js"), "module.exports = 1;\n");
  fs.writeFileSync(
    path.join(srcDir, "project.config.json"),
    JSON.stringify({
      name: "no-symlink-nm",
      checks: { "app:ok": "node -e \"process.exit(0)\"" },
    })
  );

  const res = runCli([
    "gate",
    srcDir,
    "--workdir",
    buildDir,
    "--no-symlink-node-modules",
    "--json",
  ]);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.existsSync(path.join(buildDir, "node_modules")), false);
});
