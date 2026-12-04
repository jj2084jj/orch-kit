#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(__filename), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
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
    fail(`JSON parse error (${relPath}): ${err.message}`);
    return null;
  }
}

const registry = checkJson(".agents/orchestration/registry.json");
const plugin = checkJson(".claude-plugin/plugin.json");
const marketplace = checkJson(".claude-plugin/marketplace.json");
const tplCfg = checkJson("templates/project.config.json");

// 1. Registry, execution profiles & version consistency validation
if (registry) {
  if (!registry.coordinator_protocol?.one_to_one_todo_gate?.enabled) {
    fail("one_to_one_todo_gate.enabled must be true");
  }
  if (registry.skill_taxonomy?.namespace_prefix !== "sk-") {
    fail("skill_taxonomy.namespace_prefix must be 'sk-'");
  }
  if (registry.version !== pkg.version) {
    fail(`Version mismatch: registry.json (${registry.version}) !== package.json (${pkg.version})`);
  }
  for (const profile of ["light", "standard", "deep"]) {
    const cfg = registry.execution_profiles?.[profile];
    if (!cfg || typeof cfg.model_tier !== "string" || typeof cfg.effort !== "string") {
      fail(`registry.json missing valid execution_profiles.${profile} (model_tier, effort)`);
    }
  }
}

// 2. Strict Claude Code plugin / marketplace schema validation
if (plugin) {
  for (const field of ["name", "version", "description"]) {
    if (!plugin[field] || typeof plugin[field] !== "string") {
      fail(`.claude-plugin/plugin.json missing required string field: ${field}`);
    }
  }
  if (plugin.version && plugin.version !== pkg.version) {
    fail(`Version mismatch: .claude-plugin/plugin.json (${plugin.version}) !== package.json (${pkg.version})`);
  }
  if (!plugin.author || typeof plugin.author.name !== "string") {
    fail(".claude-plugin/plugin.json requires author.name string");
  }
}

if (marketplace) {
  if (!marketplace.name || !marketplace.owner?.name || !Array.isArray(marketplace.plugins)) {
    fail(".claude-plugin/marketplace.json missing required fields (name, owner.name, plugins[])");
  }
}

// 3. External tool neutrality check
if (tplCfg) {
  if (tplCfg.orchestration?.screenshotTool !== null || tplCfg.design?.provider !== null) {
    fail("templates/project.config.json must keep screenshotTool and design.provider set to null by default.");
  }
}

// 4. Strict agentskills.io specification check
const NAME_REGEX = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const skillsRoot = path.join(root, ".agents/skills");
const skillDirs = fs
  .readdirSync(skillsRoot, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);

for (const dir of skillDirs) {
  if (!dir.startsWith("sk-")) {
    fail(`Skill namespace violation (sk-* prefix required): ${dir}`);
  }
  const skillFile = path.join(skillsRoot, dir, "SKILL.md");
  if (!fs.existsSync(skillFile)) {
    fail(`Missing SKILL.md: ${dir}`);
    continue;
  }
  const content = fs.readFileSync(skillFile, "utf8");
  const lines = content.split(/\r?\n/);
  if (lines.length > 500) {
    fail(`SKILL.md exceeds 500-line limit (${lines.length} lines): ${dir}/SKILL.md`);
  }
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) {
    fail(`Missing YAML frontmatter: ${dir}/SKILL.md`);
    continue;
  }
  const fm = match[1];
  const nameMatch = fm.match(/^name:\s*(\S+)/m);
  if (!nameMatch) {
    fail(`Missing frontmatter name: ${dir}/SKILL.md`);
  } else {
    const skillName = nameMatch[1].trim();
    if (skillName !== dir) {
      fail(`agentskills.io violation: folder name (${dir}) does not match frontmatter name (${skillName})`);
    }
    if (skillName.length > 64 || !NAME_REGEX.test(skillName)) {
      fail(`agentskills.io violation: invalid skill name format (${skillName})`);
    }
  }
  if (!/^description:\s*\S+/m.test(fm)) {
    fail(`Missing frontmatter description: ${dir}/SKILL.md`);
  }
}

if (registry && registry.skill_weights) {
  for (const dir of skillDirs) {
    const weightCfg = registry.skill_weights[dir];
    if (!weightCfg || !["light", "standard", "deep"].includes(weightCfg.default)) {
      fail(`registry.json missing valid skill_weights.${dir} entry`);
      continue;
    }
    if (weightCfg.deep_reference) {
      const refFull = path.join(root, weightCfg.deep_reference);
      if (!fs.existsSync(refFull)) {
        fail(`registry.json skill_weights.${dir}.deep_reference not found: ${weightCfg.deep_reference}`);
      } else {
        const refLines = fs.readFileSync(refFull, "utf8").split(/\r?\n/).length;
        if (refLines > 500) {
          fail(`deep reference exceeds 500-line limit (${refLines} lines): ${weightCfg.deep_reference}`);
        }
      }
    }
  }
}

if (plugin && Array.isArray(plugin.skills)) {
  for (const s of plugin.skills) {
    if (!fs.existsSync(path.join(root, s, "SKILL.md"))) {
      fail(`Skill path in plugin.json does not exist: ${s}`);
    }
  }
}

if (errors > 0) {
  console.error(`\nValidation failed: ${errors} error(s)`);
  process.exit(1);
}

console.log(
  `[PASS] orch-kit v${pkg.version} strict validation passed (agentskills.io spec + ${skillDirs.length} sk-* skills + Claude Plugin schema + Fail-Closed)`
);
