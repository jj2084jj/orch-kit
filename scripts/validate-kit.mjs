#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
let errors = 0;

function fail(msg) {
  console.error(`[FAIL] ${msg}`);
  errors++;
}

function checkJson(relPath) {
  const full = path.join(root, relPath);
  try {
    return JSON.parse(fs.readFileSync(full, "utf8"));
  } catch (err) {
    fail(`JSON 파싱 오류 (${relPath}): ${err.message}`);
    return null;
  }
}

const registry = checkJson(".agents/orchestration/registry.json");
const plugin = checkJson(".claude-plugin/plugin.json");
const marketplace = checkJson(".claude-plugin/marketplace.json");
const tplCfg = checkJson("templates/project.config.json");

// 1. Registry 검증
if (registry) {
  if (!registry.coordinator_protocol?.one_to_one_todo_gate?.enabled) {
    fail("one_to_one_todo_gate.enabled must be true");
  }
  if (registry.skill_taxonomy?.namespace_prefix !== "sk-") {
    fail("skill_taxonomy.namespace_prefix must be 'sk-'");
  }
}

// 2. Claude Code 플러그인/마켓플레이스 엄격 스키마 검증
if (plugin) {
  for (const field of ["name", "version", "description"]) {
    if (!plugin[field] || typeof plugin[field] !== "string") {
      fail(`.claude-plugin/plugin.json 필수 문자열 필드 누락: ${field}`);
    }
  }
  if (!plugin.author || typeof plugin.author.name !== "string") {
    fail(".claude-plugin/plugin.json author.name 객체 필수");
  }
}

if (marketplace) {
  if (!marketplace.name || !marketplace.owner?.name || !Array.isArray(marketplace.plugins)) {
    fail(".claude-plugin/marketplace.json 필수 스키마 누락 (name, owner.name, plugins[])");
  }
}

// 3. 외부 도구 중립화 검증
if (tplCfg) {
  if (tplCfg.orchestration?.screenshotTool !== null || tplCfg.design?.provider !== null) {
    fail("templates/project.config.json의 screenshotTool 및 design.provider는 기본 null이어야 합니다.");
  }
}

// 4. agentskills.io 공식 스펙 엄격 검증
const NAME_REGEX = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const skillsRoot = path.join(root, ".agents/skills");
const skillDirs = fs
  .readdirSync(skillsRoot, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);

for (const dir of skillDirs) {
  if (!dir.startsWith("sk-")) {
    fail(`스킬 네임스페이스 규칙 위반 (sk-* 필수): ${dir}`);
  }
  const skillFile = path.join(skillsRoot, dir, "SKILL.md");
  if (!fs.existsSync(skillFile)) {
    fail(`누락된 SKILL.md: ${dir}`);
    continue;
  }
  const content = fs.readFileSync(skillFile, "utf8");
  const lines = content.split(/\r?\n/);
  if (lines.length > 500) {
    fail(`SKILL.md 500줄 상한 초과 (${lines.length}줄): ${dir}/SKILL.md`);
  }
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) {
    fail(`YAML frontmatter 누락: ${dir}/SKILL.md`);
    continue;
  }
  const fm = match[1];
  const nameMatch = fm.match(/^name:\s*(\S+)/m);
  if (!nameMatch) {
    fail(`frontmatter name 누락: ${dir}/SKILL.md`);
  } else {
    const skillName = nameMatch[1].trim();
    if (skillName !== dir) {
      fail(`agentskills.io 위반: 폴더명(${dir})과 name(${skillName}) 불일치`);
    }
    if (skillName.length > 64 || !NAME_REGEX.test(skillName)) {
      fail(`agentskills.io 위반: name 형식 오류(${skillName})`);
    }
  }
  if (!/^description:\s*\S+/m.test(fm)) {
    fail(`frontmatter description 누락: ${dir}/SKILL.md`);
  }
}

if (plugin && Array.isArray(plugin.skills)) {
  for (const s of plugin.skills) {
    if (!fs.existsSync(path.join(root, s, "SKILL.md"))) {
      fail(`plugin.json 스킬 경로 없음: ${s}`);
    }
  }
}

if (errors > 0) {
  console.error(`\n검증 실패: 총 ${errors}개 오류`);
  process.exit(1);
}

console.log(
  `[PASS] skill-kit v1.2 엄격 검증 통과 (agentskills.io 스펙 + sk-* ${skillDirs.length}종 + Claude Plugin 스키마 + Fail-Closed)`
);
