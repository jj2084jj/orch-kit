#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, execSync } from "node:child_process";

const kitRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const argv = process.argv.slice(2);
const cmd = argv[0] || "help";

function getFlagValue(flagName) {
  const idx = argv.indexOf(flagName);
  if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith("--")) {
    return argv[idx + 1];
  }
  return null;
}

const hasFlag = (f) => argv.includes(f);
const jsonMode = hasFlag("--json");
const todoFileArg = getFlagValue("--todo");

// 플래그 및 플래그 값을 제외한 첫 번째 위치 인자를 targetDir로 사용
const positional = [];
for (let i = 1; i < argv.length; i++) {
  if (argv[i] === "--todo") {
    i++; // 다음 인자는 --todo의 값
    continue;
  }
  if (argv[i].startsWith("--")) continue;
  positional.push(argv[i]);
}
const targetDir = path.resolve(positional[0] || process.cwd());

function emitResult(ok, payload, exitCode = ok ? 0 : 1) {
  if (jsonMode) {
    process.stdout.write(JSON.stringify({ ok, ...payload }, null, 2) + "\n");
  } else if (ok) {
    console.log(`[PASS] ${payload.message}`);
  } else {
    console.error(`[FAIL] ${payload.message}`);
    if (payload.fix_hint) console.error(`  -> 해결 방법: ${payload.fix_hint}`);
  }
  if (!ok) process.exit(exitCode);
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, { recursive: true, force: true });
}

function copyIfMissing(src, dest, label) {
  if (fs.existsSync(dest)) {
    if (!jsonMode) console.log(`  = ${label} 이미 존재 (보존)`);
    return;
  }
  fs.copyFileSync(src, dest);
  if (!jsonMode) console.log(`  + ${label} 생성 완료`);
}

function getNestedValue(obj, dottedPath) {
  return dottedPath
    .split(".")
    .reduce((acc, key) => (acc && acc[key] !== undefined ? acc[key] : undefined), obj);
}

/**
 * AST(JSON 객체) 기반 재귀 치환:
 * - 특수문자 이스케이프 손상 방지
 * - 값이 없는 ${...} 변수가 포함된 배열 요소는 자동 제거해 찌꺼기 방지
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
  if (!jsonMode) console.log("  + .agents/.resolved-registry.json AST 변수 치환 완료");
}

function syncCoreAgents(dir) {
  const agentsDir = path.join(dir, ".agents");
  copyDir(path.join(kitRoot, ".agents/orchestration"), path.join(agentsDir, "orchestration"));
  copyDir(path.join(kitRoot, ".agents/rules"), path.join(agentsDir, "rules"));

  // 좀비 스킬 방지: 기존 sk-* 네임스페이스 폴더만 정리 후 최신 복사 (외부/사용자 스킬 보존)
  const destSkills = path.join(agentsDir, "skills");
  fs.mkdirSync(destSkills, { recursive: true });
  for (const entry of fs.readdirSync(destSkills, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith("sk-")) {
      fs.rmSync(path.join(destSkills, entry.name), { recursive: true, force: true });
    }
  }
  copyDir(path.join(kitRoot, ".agents/skills"), destSkills);

  // local-overrides 디렉토리는 절대 덮어쓰지 않고 보존
  const overridesDir = path.join(agentsDir, "local-overrides");
  if (!fs.existsSync(overridesDir)) {
    copyDir(path.join(kitRoot, ".agents/local-overrides"), overridesDir);
    if (!jsonMode) console.log("  + .agents/local-overrides/ 생성 완료");
  } else if (!jsonMode) {
    console.log("  = .agents/local-overrides/ 보존됨");
  }

  const claudeDir = path.join(dir, ".claude");
  const claudeSkills = path.join(claudeDir, "skills");
  fs.mkdirSync(claudeDir, { recursive: true });
  if (!fs.existsSync(claudeSkills)) {
    try {
      fs.symlinkSync("../.agents/skills", claudeSkills);
    } catch {
      copyDir(path.join(kitRoot, ".agents/skills"), claudeSkills);
    }
  }
}

const IGNORE_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "build",
  ".next",
  ".venv",
  "venv",
  "pgdata",
  ".cache",
  "vendor",
  "coverage",
  ".worktrees",
]);
const MAX_HASH_BYTES = 10 * 1024 * 1024; // 10MB 초과 파일은 메타데이터 해싱으로 OOM 방지

function computeWorkspaceHashes(dir) {
  const hashes = {};
  function walk(cur) {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      if (IGNORE_DIRS.has(entry.name)) continue;
      const full = path.join(cur, entry.name);
      const rel = path.relative(dir, full);
      if (rel === ".agents/.readonly-snapshot.json") continue;

      if (entry.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(full);
        hashes[rel] = `symlink:${linkTarget}`;
      } else if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const stat = fs.statSync(full);
        if (stat.size > MAX_HASH_BYTES) {
          hashes[rel] = `meta:${stat.size}:${Math.floor(stat.mtimeMs)}`;
        } else {
          const data = fs.readFileSync(full);
          hashes[rel] = crypto.createHash("sha256").update(data).digest("hex");
        }
      }
    }
  }
  walk(dir);
  return hashes;
}

function verifyTodoFile(todoPath) {
  const full = path.resolve(todoPath);
  if (!fs.existsSync(full)) {
    emitResult(false, {
      command: "gate --todo",
      message: `TODO 파일을 찾을 수 없습니다: ${full}`,
      fix_hint: "존재하는 TODO 마크다운 파일 경로를 --todo <path>로 지정하세요.",
    });
  }
  const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
  const unchecked = [];
  let checkedCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*-\s*\[\s*[xX]\s*\]/.test(line)) {
      checkedCount++;
    } else if (/^\s*-\s*\[\s*[ \/]\s*\]/.test(line)) {
      unchecked.push({ line: i + 1, text: line.trim() });
    }
  }

  if (checkedCount === 0 && unchecked.length === 0) {
    emitResult(false, {
      command: "gate --todo",
      message: `TODO 체크박스 항목이 0개입니다: ${full}`,
      fix_hint: "'- [ ]' 또는 '- [x]' 형식의 1:1 TODO 체크리스트를 작성하세요.",
    });
  }

  if (unchecked.length > 0) {
    emitResult(false, {
      command: "gate --todo",
      message: `미완료 TODO 항목 ${unchecked.length}건 발견 (완료 ${checkedCount}건)`,
      unchecked,
      fix_hint: "모든 미완료 항목을 완료 처리([x])하거나 보류 사유를 확정한 뒤 재실행하세요.",
    });
  }

  emitResult(true, {
    command: "gate --todo",
    checked_count: checkedCount,
    message: `1:1 TODO 게이트 통과 (완료 ${checkedCount}건, 미완료 0건)`,
  });
}

function runGate(dir) {
  if (todoFileArg) {
    verifyTodoFile(todoFileArg);
    return;
  }

  const snapPath = path.join(dir, ".agents/.readonly-snapshot.json");

  if (hasFlag("--snapshot")) {
    const hashes = computeWorkspaceHashes(dir);
    fs.mkdirSync(path.dirname(snapPath), { recursive: true });
    fs.writeFileSync(snapPath, JSON.stringify(hashes, null, 2), "utf8");
    emitResult(true, {
      command: "gate --snapshot",
      file_count: Object.keys(hashes).length,
      message: `읽기 전용 SHA-256 스냅샷 저장 (${Object.keys(hashes).length}개 파일)`,
    });
    return;
  }

  if (hasFlag("--verify-readonly")) {
    if (!fs.existsSync(snapPath)) {
      emitResult(false, {
        command: "gate --verify-readonly",
        message: "스냅샷이 없습니다.",
        fix_hint: "먼저 `skill-kit gate --snapshot`을 실행하세요.",
      });
    }
    const before = JSON.parse(fs.readFileSync(snapPath, "utf8"));
    const after = computeWorkspaceHashes(dir);
    const modified = [];
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (before[k] !== after[k]) modified.push(k);
    }
    if (modified.length > 0) {
      emitResult(false, {
        command: "gate --verify-readonly",
        modified,
        message: `읽기 전용 가드 위반! 변조된 파일 ${modified.length}개: ${modified.join(", ")}`,
        fix_hint: "읽기 전용 에이전트(sk-verifier/sk-security/sk-reflector)의 변경사항을 되돌리세요.",
      });
    }
    emitResult(true, {
      command: "gate --verify-readonly",
      modified: [],
      message: "읽기 전용 SHA-256 무결성 검증 통과 (변조 0건)",
    });
    return;
  }

  const cfgPath = path.join(dir, "project.config.json");
  if (!fs.existsSync(cfgPath)) {
    emitResult(false, {
      command: "gate",
      message: `project.config.json을 찾을 수 없습니다: ${cfgPath}`,
      fix_hint: "`npx @jj2084jj/skill-kit init`을 먼저 실행하세요.",
    });
  }

  resolveRegistry(dir);
  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  const stacks = cfg.stack || {};
  const executedCommands = [];

  for (const [name, conf] of Object.entries(stacks)) {
    if (!conf || typeof conf !== "object") continue;
    const cwd = conf.dir ? path.join(dir, conf.dir) : dir;
    if (!fs.existsSync(cwd)) {
      emitResult(false, {
        command: "gate",
        missing_dir: cwd,
        message: `project.config.json에 설정된 스택 디렉토리가 없습니다: ${name} (${cwd})`,
        fix_hint: "project.config.json의 stack.*.dir 경로를 실제 프로젝트 구조에 맞게 수정하세요.",
      });
    }

    for (const key of ["checkCommand", "testCommand", "lintCommand"]) {
      const command = conf[key];
      if (!command) continue;
      if (!jsonMode) console.log(`==> [gate] ${name}.${key}: ${command} (cwd: ${cwd})`);
      try {
        execSync(command, { cwd, stdio: jsonMode ? "pipe" : "inherit" });
        executedCommands.push({ stack: name, key, command });
      } catch (err) {
        emitResult(false, {
          command: "gate",
          failed: { stack: name, key, command },
          message: `검증 명령 실패 (${name}.${key}): ${command}`,
          fix_hint: `cd ${cwd} && ${command} 를 실행해 오류를 수정하세요.`,
        });
      }
    }
  }

  // Fail-Closed: 실행된 검증 명령이 0개면 절대 PASS 주지 않음
  if (executedCommands.length === 0) {
    emitResult(false, {
      command: "gate",
      executed_count: 0,
      message: "실행된 검증 명령이 0개입니다 (Fail-Closed 차단).",
      fix_hint: "project.config.json의 stack.*.checkCommand 또는 testCommand를 최소 1개 이상 설정하세요.",
    });
  }

  emitResult(true, {
    command: "gate",
    executed_count: executedCommands.length,
    executed: executedCommands,
    message: `skill-kit 하드 게이트 통과 (실행된 검증 명령 ${executedCommands.length}개)`,
  });
}

if (cmd === "init") {
  if (!fs.existsSync(targetDir)) {
    emitResult(false, { command: "init", message: `대상 디렉토리가 없습니다: ${targetDir}` });
  }
  if (!jsonMode) console.log(`==> skill-kit 설치: ${targetDir}`);
  syncCoreAgents(targetDir);
  copyIfMissing(path.join(kitRoot, "templates/project.config.json"), path.join(targetDir, "project.config.json"), "project.config.json");
  copyIfMissing(path.join(kitRoot, "templates/AGENTS.md"), path.join(targetDir, "AGENTS.md"), "AGENTS.md");
  copyIfMissing(path.join(kitRoot, "templates/CLAUDE.md"), path.join(targetDir, "CLAUDE.md"), "CLAUDE.md");
  resolveRegistry(targetDir);
  emitResult(true, { command: "init", target: targetDir, message: "설치 완료! 에이전트 세션에서 '/sk-setup'을 실행하세요." });
} else if (cmd === "update") {
  if (!fs.existsSync(targetDir)) {
    emitResult(false, { command: "update", message: `대상 디렉토리가 없습니다: ${targetDir}` });
  }
  if (!jsonMode) console.log(`==> skill-kit 업데이트 (local-overrides 보존, 좀비 sk-* 정리): ${targetDir}`);
  syncCoreAgents(targetDir);
  resolveRegistry(targetDir);
  emitResult(true, { command: "update", target: targetDir, message: "업데이트 완료!" });
} else if (cmd === "gate") {
  runGate(targetDir);
} else if (cmd === "validate") {
  execFileSync(process.execPath, [path.join(kitRoot, "scripts/validate-kit.mjs")], {
    stdio: "inherit",
  });
} else {
  console.log(`skill-kit v1.2 CLI

사용법:
  npx @jj2084jj/skill-kit init [dir]                    새 프로젝트 설치 + AST 변수 치환
  npx @jj2084jj/skill-kit update [dir]                  규칙·스킬 최신화 (좀비 sk-* 정리, local-overrides 보존)
  npx @jj2084jj/skill-kit gate [dir] [--json]           빌드/테스트 Fail-Closed 하드 게이트
  npx @jj2084jj/skill-kit gate --todo <file> [--json]   1:1 TODO 미완료 항목 차단 게이트
  npx @jj2084jj/skill-kit gate --snapshot [dir]         읽기 전용 SHA-256 스냅샷 저장
  npx @jj2084jj/skill-kit gate --verify-readonly [dir]  읽기 전용 무결성 검증
  npx @jj2084jj/skill-kit validate                      agentskills.io 스펙 및 매니페스트 CI 검증`);
}
