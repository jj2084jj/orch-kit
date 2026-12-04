import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
export const kitRoot = path.resolve(path.dirname(__filename), "..");
export const cliPath = path.join(kitRoot, "bin/cli.mjs");

export function makeTempDir(prefix = "orch-kit-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function runCli(args, cwd = kitRoot, extraEnv = null) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: "utf8",
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
  });
}

export function parseJsonStdout(result) {
  assert.ok(
    result.stdout && result.stdout.trim().length > 0,
    `Expected JSON stdout, got stdout="${result.stdout}" stderr="${result.stderr}"`
  );
  return JSON.parse(result.stdout);
}
