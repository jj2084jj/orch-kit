import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  MANIFEST_REL_PATH,
  TX_DIR_REL_PATH,
  TX_JOURNAL_REL_PATH,
  atomicWriteFile,
  atomicWriteJson,
  createManifest,
  getInstalledSkills,
  hashFile,
  readManifest,
  readTransactionJournal,
  resolveSafeTargetPath,
  toPosixPath,
} from "./manifest.mjs";

const CORE_AGENT_SUBDIRS = [
  ".agents/orchestration",
  ".agents/rules",
];

const PRUNE_STOP_DIRS = new Set([
  ".agents",
  ".agents/orchestration",
  ".agents/rules",
  ".agents/skills",
  ".claude",
  ".claude/skills",
]);

function lstatOrNull(absPath) {
  try {
    return fs.lstatSync(absPath);
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return null;
    throw err;
  }
}

function walkFiles(rootDir, baseDir = rootDir) {
  const results = [];
  if (!fs.existsSync(rootDir)) return results;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, baseDir));
    } else if (entry.isFile()) {
      results.push({
        absPath: full,
        relPath: toPosixPath(path.relative(baseDir, full)),
      });
    }
  }
  return results;
}

export function listKitSkillNames(kitRoot) {
  const skillsDir = path.join(kitRoot, ".agents/skills");
  if (!fs.existsSync(skillsDir)) return [];
  return fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(skillsDir, d.name, "SKILL.md")))
    .map((d) => d.name)
    .sort();
}

function collectKitDistribution(kitRoot, options = {}) {
  const { selectedSkills = null } = options;
  const pkgPath = path.join(kitRoot, "package.json");
  let kitName = "@jj2084jj/orch-kit";
  let kitVersion = "0.0.0";
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    if (pkg.name) kitName = pkg.name;
    if (pkg.version) kitVersion = pkg.version;
  }

  const files = new Map();
  for (const subdir of CORE_AGENT_SUBDIRS) {
    const absSubdir = path.join(kitRoot, subdir);
    for (const file of walkFiles(absSubdir, kitRoot)) {
      files.set(file.relPath, {
        relPath: file.relPath,
        srcPath: file.absPath,
        sha256: hashFile(file.absPath),
      });
    }
  }

  const availableSkills = new Set();
  const skillsDir = path.join(kitRoot, ".agents/skills");
  const allSkillsMap = new Map();
  if (fs.existsSync(skillsDir)) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillRoot = path.join(skillsDir, entry.name);
      const skillFiles = walkFiles(skillRoot, skillRoot).map((f) => ({
        relWithinSkill: f.relPath,
        srcPath: f.absPath,
        sha256: hashFile(f.absPath),
      }));
      if (skillFiles.length > 0) {
        availableSkills.add(entry.name);
        allSkillsMap.set(entry.name, skillFiles);
      }
    }
  }

  let selectedSet = null;
  if (Array.isArray(selectedSkills)) {
    const unknown = selectedSkills.filter((s) => !availableSkills.has(s));
    if (unknown.length > 0) {
      throw new Error(
        `Unknown skill(s): ${unknown.join(", ")}. Available skills: ${[...availableSkills].sort().join(", ")}`
      );
    }
    selectedSet = new Set(selectedSkills);
  }

  const skills = new Map();
  for (const [skillName, skillFiles] of allSkillsMap.entries()) {
    if (selectedSet && !selectedSet.has(skillName)) continue;
    skills.set(skillName, skillFiles);
    for (const sf of skillFiles) {
      const relPath = `.agents/skills/${skillName}/${sf.relWithinSkill}`;
      files.set(relPath, {
        relPath,
        srcPath: sf.srcPath,
        sha256: sf.sha256,
      });
    }
  }

  return { kitName, kitVersion, files, skills, availableSkills: [...availableSkills].sort() };
}

function isLegacyDirSymlinkToAgentsSkills(targetDir) {
  const claudeSkillsAbs = path.join(targetDir, ".claude/skills");
  const agentsSkillsAbs = path.join(targetDir, ".agents/skills");
  const st = lstatOrNull(claudeSkillsAbs);
  if (!st || !st.isSymbolicLink()) return false;
  const rawTarget = fs.readlinkSync(claudeSkillsAbs);
  const resolvedTarget = path.resolve(path.dirname(claudeSkillsAbs), rawTarget);
  if (path.resolve(resolvedTarget) === path.resolve(agentsSkillsAbs)) {
    return true;
  }
  try {
    if (fs.existsSync(claudeSkillsAbs) && fs.existsSync(agentsSkillsAbs)) {
      return fs.realpathSync(claudeSkillsAbs) === fs.realpathSync(agentsSkillsAbs);
    }
  } catch {
    // ignore broken symlink resolution
  }
  return false;
}

function symlinkTargetsMatch(linkAbsPath, currentRawTarget, expectedRawTarget) {
  if (currentRawTarget === expectedRawTarget) return true;
  const dir = path.dirname(linkAbsPath);
  return (
    path.resolve(dir, currentRawTarget) === path.resolve(dir, expectedRawTarget)
  );
}

function dirMatchesSkillFiles(dirAbsPath, skillFiles) {
  const diskFiles = walkFiles(dirAbsPath, dirAbsPath);
  if (diskFiles.length !== skillFiles.length) return false;
  const expectedMap = new Map(skillFiles.map((f) => [f.relWithinSkill, f.sha256]));
  for (const df of diskFiles) {
    const expectedSha = expectedMap.get(df.relPath);
    if (!expectedSha) return false;
    if (hashFile(df.absPath) !== expectedSha) return false;
  }
  return true;
}

function computeRelativeSkillSymlinkTarget(targetDir, skillName) {
  const claudeSkillsAbs = path.join(targetDir, ".claude/skills");
  const agentsSkillAbs = path.join(targetDir, ".agents/skills", skillName);
  let fromDir = claudeSkillsAbs;
  const st = lstatOrNull(claudeSkillsAbs);
  if (st && st.isSymbolicLink()) {
    try {
      fromDir = fs.realpathSync(claudeSkillsAbs);
    } catch {
      fromDir = claudeSkillsAbs;
    }
  }
  return toPosixPath(path.relative(fromDir, agentsSkillAbs));
}

function buildDesiredEntries(targetDir, dist, claudeSkillsMode) {
  const desired = new Map();

  for (const [relPath, fileInfo] of dist.files.entries()) {
    desired.set(relPath, {
      type: "file",
      relPath,
      srcPath: fileInfo.srcPath,
      sha256: fileInfo.sha256,
    });
  }

  if (claudeSkillsMode === "per-skill-symlink") {
    for (const [skillName, skillFiles] of dist.skills.entries()) {
      const relPath = `.claude/skills/${skillName}`;
      desired.set(relPath, {
        type: "symlink",
        relPath,
        target: computeRelativeSkillSymlinkTarget(targetDir, skillName),
        skillName,
        skillFiles,
      });
    }
  } else if (claudeSkillsMode === "per-skill-copy") {
    for (const [skillName, skillFiles] of dist.skills.entries()) {
      for (const sf of skillFiles) {
        const relPath = `.claude/skills/${skillName}/${sf.relWithinSkill}`;
        desired.set(relPath, {
          type: "file",
          relPath,
          srcPath: sf.srcPath,
          sha256: sf.sha256,
        });
      }
    }
  }

  return desired;
}

function toManifestEntry(spec) {
  if (spec.type === "file") {
    return { type: "file", sha256: spec.sha256 };
  }
  return { type: "symlink", target: spec.target };
}

function listPreservedUntrackedSkills(targetDir, dist, claudeSkillsMode) {
  const preserved = [];
  const agentsSkillsDir = path.join(targetDir, ".agents/skills");
  if (fs.existsSync(agentsSkillsDir)) {
    for (const entry of fs.readdirSync(agentsSkillsDir, { withFileTypes: true })) {
      if (!dist.skills.has(entry.name)) {
        preserved.push(`.agents/skills/${entry.name}`);
      }
    }
  }
  if (claudeSkillsMode !== "legacy-dir-symlink") {
    const claudeSkillsDir = path.join(targetDir, ".claude/skills");
    const st = lstatOrNull(claudeSkillsDir);
    if (st && (st.isDirectory() || st.isSymbolicLink())) {
      try {
        for (const entry of fs.readdirSync(claudeSkillsDir, { withFileTypes: true })) {
          if (!dist.skills.has(entry.name)) {
            preserved.push(`.claude/skills/${entry.name}`);
          }
        }
      } catch {
        // ignore unreadable symlink target
      }
    }
  }
  return preserved.sort();
}

function chooseClaudeSkillsMode(targetDir, previousManifest, claudeLinkStrategy) {
  const claudeSkillsAbs = path.join(targetDir, ".claude/skills");
  const st = lstatOrNull(claudeSkillsAbs);

  if (isLegacyDirSymlinkToAgentsSkills(targetDir)) {
    return { mode: "legacy-dir-symlink", collision: null };
  }
  if (st && !st.isDirectory() && !st.isSymbolicLink()) {
    return {
      mode: "blocked",
      collision: {
        path: ".claude/skills",
        reason: "type-mismatch",
        message: ".claude/skills exists as a regular file instead of a directory.",
      },
    };
  }

  if (claudeLinkStrategy === "copy") {
    return { mode: "per-skill-copy", collision: null };
  }
  if (claudeLinkStrategy === "symlink") {
    return { mode: "per-skill-symlink", collision: null };
  }
  if (previousManifest?.claudeSkillsMode === "per-skill-copy") {
    return { mode: "per-skill-copy", collision: null };
  }
  return { mode: "per-skill-symlink", collision: null };
}

export function planSync(targetDir, kitRoot, options = {}) {
  const { claudeLinkStrategy = "auto", selectedSkills = null } = options;

  const journal = readTransactionJournal(targetDir);
  let recoveredFromTx = false;
  let previousManifest = null;
  let journalPlannedEntries = {};

  if (journal && !journal.corrupt) {
    recoveredFromTx = true;
    journalPlannedEntries = journal.plannedEntries || {};
  } else if (journal && journal.corrupt) {
    recoveredFromTx = true;
  }

  try {
    previousManifest = readManifest(targetDir);
  } catch (err) {
    if (journal && !journal.corrupt && journal.previousManifest) {
      previousManifest = journal.previousManifest;
    } else {
      throw err;
    }
  }

  if (!previousManifest && journal && !journal.corrupt && journal.previousManifest) {
    previousManifest = journal.previousManifest;
  }

  // When selectedSkills is not explicitly passed (e.g., `orch-kit update`), preserve the
  // project's manifest-recorded installedSkills subset (filtering out skills deprecated from the kit).
  let effectiveSelectedSkills = selectedSkills;
  if (effectiveSelectedSkills === null && Array.isArray(previousManifest?.installedSkills)) {
    const allDist = collectKitDistribution(kitRoot);
    const availableSet = new Set(allDist.availableSkills);
    effectiveSelectedSkills = previousManifest.installedSkills.filter((s) => availableSet.has(s));
  }

  const dist = collectKitDistribution(kitRoot, { selectedSkills: effectiveSelectedSkills });
  const installedSkills = [...dist.skills.keys()].sort();

  const prevEntries = previousManifest?.entries || {};
  const { mode: claudeSkillsMode, collision: claudeCollision } = chooseClaudeSkillsMode(
    targetDir,
    previousManifest,
    claudeLinkStrategy
  );

  const desired = buildDesiredEntries(targetDir, dist, claudeSkillsMode);

  const ops = [];
  const conflicts = [];
  const stats = {
    created: [],
    updated: [],
    adopted: [],
    unchanged: [],
    removed: [],
  };

  if (claudeCollision) {
    conflicts.push(claudeCollision);
  }

  // 1. Evaluate all desired kit entries
  for (const [relPath, spec] of desired.entries()) {
    const absPath = resolveSafeTargetPath(targetDir, relPath);
    const st = lstatOrNull(absPath);
    const prevEntry = prevEntries[relPath] || null;
    const txEntry = journalPlannedEntries[relPath] || null;

    if (!st) {
      ops.push({ action: "create", relPath, absPath, spec });
      stats.created.push(relPath);
      continue;
    }

    if (spec.type === "file") {
      if (!st.isFile()) {
        conflicts.push({
          path: relPath,
          reason: prevEntry ? "modified-managed" : "unmanaged-collision",
          message: `Expected a regular file at ${relPath}, but found a different entry type.`,
        });
        ops.push({ action: "overwrite-conflict", relPath, absPath, spec });
        continue;
      }

      const currentSha = hashFile(absPath);
      if (currentSha === spec.sha256) {
        if (prevEntry) {
          stats.unchanged.push(relPath);
        } else {
          stats.adopted.push(relPath);
        }
        continue;
      }

      const matchesPrev = prevEntry?.type === "file" && prevEntry.sha256 === currentSha;
      const matchesTx = txEntry?.type === "file" && txEntry.sha256 === currentSha;

      if (matchesPrev || matchesTx) {
        ops.push({ action: "update", relPath, absPath, spec });
        stats.updated.push(relPath);
      } else {
        conflicts.push({
          path: relPath,
          reason: prevEntry ? "modified-managed" : "unmanaged-collision",
          message: prevEntry
            ? `Managed file has local modifications: ${relPath}`
            : `Existing file differs from package distribution (unknown origin): ${relPath}`,
        });
        ops.push({ action: "overwrite-conflict", relPath, absPath, spec });
      }
      continue;
    }

    if (spec.type === "symlink") {
      if (st.isSymbolicLink()) {
        const currentTarget = fs.readlinkSync(absPath);
        if (symlinkTargetsMatch(absPath, currentTarget, spec.target)) {
          if (prevEntry) {
            stats.unchanged.push(relPath);
          } else {
            stats.adopted.push(relPath);
          }
          continue;
        }
        const matchesPrev =
          prevEntry?.type === "symlink" &&
          symlinkTargetsMatch(absPath, currentTarget, prevEntry.target);
        const matchesTx =
          txEntry?.type === "symlink" &&
          symlinkTargetsMatch(absPath, currentTarget, txEntry.target);
        if (matchesPrev || matchesTx) {
          ops.push({ action: "update", relPath, absPath, spec });
          stats.updated.push(relPath);
        } else {
          conflicts.push({
            path: relPath,
            reason: prevEntry ? "modified-managed" : "unmanaged-collision",
            message: `Existing symlink points to a different target: ${relPath} -> ${currentTarget}`,
          });
          ops.push({ action: "overwrite-conflict", relPath, absPath, spec });
        }
        continue;
      }

      if (st.isDirectory() && dirMatchesSkillFiles(absPath, spec.skillFiles)) {
        // Legacy copied directory whose contents match the exact kit distribution: safe migration
        ops.push({ action: "update", relPath, absPath, spec, replaceDir: true });
        stats.adopted.push(relPath);
        continue;
      }

      conflicts.push({
        path: relPath,
        reason: prevEntry ? "modified-managed" : "unmanaged-collision",
        message: `Existing skill path differs from package distribution or contains untracked files: ${relPath}`,
      });
      ops.push({ action: "overwrite-conflict", relPath, absPath, spec, replaceDir: st.isDirectory() });
    }
  }

  // 2. Evaluate managed entries removed from newer kit distribution
  const candidateRemovedPaths = new Set([
    ...Object.keys(prevEntries),
    ...Object.keys(journalPlannedEntries),
  ]);

  for (const relPath of [...candidateRemovedPaths].sort()) {
    if (desired.has(relPath)) continue;

    // If switching from per-skill-copy to per-skill-symlink, skip child files covered by parent symlink op
    const isCoveredByDesiredParent = [...desired.keys()].some(
      (k) => desired.get(k).type === "symlink" && relPath.startsWith(`${k}/`)
    );
    if (isCoveredByDesiredParent) continue;

    const absPath = resolveSafeTargetPath(targetDir, relPath);
    const st = lstatOrNull(absPath);
    if (!st) continue;

    const prevEntry = prevEntries[relPath] || null;
    const txEntry = journalPlannedEntries[relPath] || null;

    let isCleanManaged = false;
    if (st.isFile()) {
      const currentSha = hashFile(absPath);
      if (
        (prevEntry?.type === "file" && prevEntry.sha256 === currentSha) ||
        (txEntry?.type === "file" && txEntry.sha256 === currentSha)
      ) {
        isCleanManaged = true;
      }
    } else if (st.isSymbolicLink()) {
      const currentTarget = fs.readlinkSync(absPath);
      if (
        (prevEntry?.type === "symlink" &&
          symlinkTargetsMatch(absPath, currentTarget, prevEntry.target)) ||
        (txEntry?.type === "symlink" &&
          symlinkTargetsMatch(absPath, currentTarget, txEntry.target))
      ) {
        isCleanManaged = true;
      }
    }

    if (isCleanManaged) {
      ops.push({ action: "remove", relPath, absPath, prevEntry: prevEntry || txEntry });
      stats.removed.push(relPath);
    } else {
      conflicts.push({
        path: relPath,
        reason: "modified-removed-managed",
        message: `Removed managed file has local modifications and was preserved: ${relPath}`,
      });
      ops.push({ action: "remove-conflict", relPath, absPath, prevEntry: prevEntry || txEntry });
    }
  }

  const preservedUntracked = listPreservedUntrackedSkills(targetDir, dist, claudeSkillsMode);

  const plannedEntries = {};
  for (const [relPath, spec] of desired.entries()) {
    plannedEntries[relPath] = toManifestEntry(spec);
  }

  return {
    kitName: dist.kitName,
    kitVersion: dist.kitVersion,
    claudeSkillsMode,
    installedSkills,
    previousManifest,
    recoveredFromTx,
    desired,
    plannedEntries,
    ops,
    conflicts,
    stats,
    preservedUntracked,
  };
}

function cleanupLeftoverTempFiles(targetDir) {
  const roots = [
    path.join(targetDir, ".agents"),
    path.join(targetDir, ".claude/skills"),
  ];
  function walk(dir) {
    const st = lstatOrNull(dir);
    if (!st || !st.isDirectory()) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.name.includes(".orch-kit-tmp-")) {
        fs.rmSync(full, { recursive: true, force: true });
      } else if (entry.isDirectory() && entry.name !== ".orch-kit-tx") {
        walk(full);
      }
    }
  }
  for (const r of roots) walk(r);
}

function atomicWriteSymlink(destPath, linkTarget) {
  const dir = path.dirname(destPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpName = `.${path.basename(destPath)}.orch-kit-tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  const tmpPath = path.join(dir, tmpName);
  try {
    if (process.platform === "win32") {
      // Windows directory junctions require an absolute target path and work without admin privileges
      const absTarget = path.resolve(dir, linkTarget);
      fs.symlinkSync(absTarget, tmpPath, "junction");
    } else {
      fs.symlinkSync(linkTarget, tmpPath);
    }
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    try {
      if (lstatOrNull(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

function pruneEmptyParentDirs(targetDir, removedAbsPath) {
  let cur = path.dirname(removedAbsPath);
  const root = path.resolve(targetDir);
  while (cur.startsWith(root) && cur !== root) {
    const rel = toPosixPath(path.relative(root, cur));
    if (PRUNE_STOP_DIRS.has(rel) || !rel.startsWith(".agents/") && !rel.startsWith(".claude/")) {
      break;
    }
    try {
      if (fs.readdirSync(cur).length === 0) {
        fs.rmdirSync(cur);
        cur = path.dirname(cur);
      } else {
        break;
      }
    } catch {
      break;
    }
  }
}

function copySkillFilesFallback(targetDir, spec) {
  const createdEntries = {};
  for (const sf of spec.skillFiles) {
    const relPath = `.claude/skills/${spec.skillName}/${sf.relWithinSkill}`;
    const absPath = resolveSafeTargetPath(targetDir, relPath);
    atomicWriteFile(absPath, fs.readFileSync(sf.srcPath));
    createdEntries[relPath] = { type: "file", sha256: sf.sha256 };
  }
  return createdEntries;
}

function backupExistingPath(absPath, backupRoot, idx) {
  const st = lstatOrNull(absPath);
  if (!st) return { existed: false };
  fs.mkdirSync(backupRoot, { recursive: true });
  const backupPath = path.join(backupRoot, `entry-${idx}`);
  if (st.isSymbolicLink()) {
    return { existed: true, type: "symlink", target: fs.readlinkSync(absPath) };
  }
  if (st.isFile()) {
    fs.copyFileSync(absPath, backupPath);
    return { existed: true, type: "file", backupPath };
  }
  if (st.isDirectory()) {
    fs.cpSync(absPath, backupPath, { recursive: true, force: true });
    return { existed: true, type: "directory", backupPath };
  }
  return { existed: false };
}

function restoreBackup(absPath, backup) {
  const curSt = lstatOrNull(absPath);
  if (curSt) {
    fs.rmSync(absPath, { recursive: true, force: true });
  }
  if (!backup.existed) return;
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  if (backup.type === "symlink") {
    fs.symlinkSync(backup.target, absPath);
  } else if (backup.type === "file") {
    fs.copyFileSync(backup.backupPath, absPath);
  } else if (backup.type === "directory") {
    fs.cpSync(backup.backupPath, absPath, { recursive: true, force: true });
  }
}

function ensureLocalOverrides(targetDir, kitRoot) {
  const overridesDir = path.join(targetDir, ".agents/local-overrides");
  if (!fs.existsSync(overridesDir)) {
    fs.mkdirSync(overridesDir, { recursive: true });
    fs.cpSync(path.join(kitRoot, ".agents/local-overrides"), overridesDir, {
      recursive: true,
      force: true,
    });
    return "created";
  }
  return "preserved";
}

export function syncKit(targetDir, kitRoot, options = {}) {
  const {
    force = false,
    dryRun = false,
    claudeLinkStrategy = "auto",
    selectedSkills = null,
    _onBeforeApplyOp = null,
    _skipRollbackOnError = false,
  } = options;

  const plan = planSync(targetDir, kitRoot, { claudeLinkStrategy, selectedSkills });

  if (plan.conflicts.length > 0 && !force) {
    return {
      ok: false,
      dryRun,
      recoveredFromTx: plan.recoveredFromTx,
      claudeSkillsMode: plan.claudeSkillsMode,
      installedSkills: plan.installedSkills,
      manifestPath: path.join(targetDir, MANIFEST_REL_PATH),
      localOverridesStatus: fs.existsSync(path.join(targetDir, ".agents/local-overrides"))
        ? "preserved"
        : "pending",
      conflicts: plan.conflicts,
      summary: {
        created: plan.stats.created.length,
        updated: plan.stats.updated.length,
        adopted: plan.stats.adopted.length,
        unchanged: plan.stats.unchanged.length,
        removed: plan.stats.removed.length,
        conflicts: plan.conflicts.length,
        preserved_untracked: plan.preservedUntracked,
        recovered_from_tx: plan.recoveredFromTx,
      },
    };
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      recoveredFromTx: plan.recoveredFromTx,
      claudeSkillsMode: plan.claudeSkillsMode,
      installedSkills: plan.installedSkills,
      manifestPath: path.join(targetDir, MANIFEST_REL_PATH),
      localOverridesStatus: fs.existsSync(path.join(targetDir, ".agents/local-overrides"))
        ? "preserved"
        : "would-create",
      conflicts: force ? plan.conflicts : [],
      summary: {
        created: plan.stats.created.length,
        updated: plan.stats.updated.length,
        adopted: plan.stats.adopted.length,
        unchanged: plan.stats.unchanged.length,
        removed: plan.stats.removed.length,
        conflicts: plan.conflicts.length,
        preserved_untracked: plan.preservedUntracked,
        recovered_from_tx: plan.recoveredFromTx,
      },
    };
  }

  cleanupLeftoverTempFiles(targetDir);

  const txDir = path.join(targetDir, TX_DIR_REL_PATH);
  const journalPath = path.join(targetDir, TX_JOURNAL_REL_PATH);
  const backupRoot = path.join(txDir, "backup");
  fs.mkdirSync(txDir, { recursive: true });

  atomicWriteJson(journalPath, {
    schemaVersion: 1,
    startedAt: new Date().toISOString(),
    previousManifest: plan.previousManifest,
    plannedEntries: plan.plannedEntries,
  });

  const appliedBackups = [];
  const finalEntries = { ...plan.plannedEntries };
  let effectiveClaudeMode = plan.claudeSkillsMode;

  try {
    // Ensure .claude/skills directory exists when using per-skill modes
    if (effectiveClaudeMode === "per-skill-symlink" || effectiveClaudeMode === "per-skill-copy") {
      fs.mkdirSync(path.join(targetDir, ".claude/skills"), { recursive: true });
    }

    const writeOps = plan.ops.filter(
      (op) =>
        op.action === "create" ||
        op.action === "update" ||
        (force && op.action === "overwrite-conflict")
    );
    const removeOps = plan.ops.filter(
      (op) => op.action === "remove" || (force && op.action === "remove-conflict")
    );

    let opIdx = 0;
    for (const op of writeOps) {
      if (typeof _onBeforeApplyOp === "function") {
        _onBeforeApplyOp(op, opIdx);
      }

      const backup = backupExistingPath(op.absPath, backupRoot, opIdx++);
      appliedBackups.push({ absPath: op.absPath, backup });

      if (op.spec.type === "file") {
        const curSt = lstatOrNull(op.absPath);
        if (curSt && curSt.isDirectory()) {
          fs.rmSync(op.absPath, { recursive: true, force: true });
        }
        atomicWriteFile(op.absPath, fs.readFileSync(op.spec.srcPath));
      } else if (op.spec.type === "symlink") {
        const curSt = lstatOrNull(op.absPath);
        if (curSt && curSt.isDirectory()) {
          fs.rmSync(op.absPath, { recursive: true, force: true });
        }
        try {
          atomicWriteSymlink(op.absPath, op.spec.target);
        } catch (err) {
          if (
            claudeLinkStrategy === "auto" &&
            err &&
            ["EPERM", "EACCES", "ENOTSUP", "EINVAL"].includes(err.code)
          ) {
            // Fallback to per-skill copy when OS disallows symlinks
            delete finalEntries[op.relPath];
            const copied = copySkillFilesFallback(targetDir, op.spec);
            Object.assign(finalEntries, copied);
            effectiveClaudeMode = "per-skill-copy";
          } else {
            throw err;
          }
        }
      }
    }

    for (const op of removeOps) {
      if (typeof _onBeforeApplyOp === "function") {
        _onBeforeApplyOp(op, opIdx);
      }
      const backup = backupExistingPath(op.absPath, backupRoot, opIdx++);
      appliedBackups.push({ absPath: op.absPath, backup });

      const curSt = lstatOrNull(op.absPath);
      if (curSt) {
        fs.rmSync(op.absPath, { recursive: true, force: true });
        pruneEmptyParentDirs(targetDir, op.absPath);
      }
    }

    const localOverridesStatus = ensureLocalOverrides(targetDir, kitRoot);

    const newManifest = createManifest({
      kitName: plan.kitName,
      kitVersion: plan.kitVersion,
      claudeSkillsMode: effectiveClaudeMode,
      installedSkills: plan.installedSkills,
      entries: finalEntries,
    });
    const manifestPath = path.join(targetDir, MANIFEST_REL_PATH);
    atomicWriteJson(manifestPath, newManifest);

    // Commit complete: clean up transaction state
    fs.rmSync(txDir, { recursive: true, force: true });

    const forcedOverwriteCount = force
      ? plan.ops.filter((o) => o.action === "overwrite-conflict").length
      : 0;
    const forcedRemoveCount = force
      ? plan.ops.filter((o) => o.action === "remove-conflict").length
      : 0;

    return {
      ok: true,
      dryRun: false,
      recoveredFromTx: plan.recoveredFromTx,
      claudeSkillsMode: effectiveClaudeMode,
      installedSkills: plan.installedSkills,
      manifestPath,
      localOverridesStatus,
      conflicts: [],
      summary: {
        created: plan.stats.created.length,
        updated: plan.stats.updated.length + forcedOverwriteCount,
        adopted: plan.stats.adopted.length,
        unchanged: plan.stats.unchanged.length,
        removed: plan.stats.removed.length + forcedRemoveCount,
        conflicts: 0,
        preserved_untracked: plan.preservedUntracked,
        recovered_from_tx: plan.recoveredFromTx,
      },
    };
  } catch (err) {
    if (!_skipRollbackOnError) {
      let rollbackOk = true;
      for (let i = appliedBackups.length - 1; i >= 0; i--) {
        const { absPath, backup } = appliedBackups[i];
        try {
          restoreBackup(absPath, backup);
        } catch {
          rollbackOk = false;
        }
      }
      if (rollbackOk) {
        try {
          fs.rmSync(txDir, { recursive: true, force: true });
        } catch {
          // keep txDir if cleanup fails
        }
      }
    }
    throw err;
  }
}


export function addSkills(targetDir, kitRoot, skillNames, options = {}) {
  const requested = [...new Set((skillNames || []).map((s) => String(s).trim()).filter(Boolean))];
  if (requested.length === 0) {
    throw new Error("Specify at least one skill name to add (e.g., `orch-kit add sk-pm sk-dev`).");
  }

  const available = listKitSkillNames(kitRoot);
  const availableSet = new Set(available);
  const unknown = requested.filter((s) => !availableSet.has(s));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown skill(s): ${unknown.join(", ")}. Available skills: ${available.join(", ")}`
    );
  }

  const prevManifest = readManifest(targetDir);
  const current = getInstalledSkills(prevManifest, availableSet);
  const unionSkills = [...new Set([...current, ...requested])].sort();
  const newlyAdded = requested.filter((s) => !current.includes(s));

  const res = syncKit(targetDir, kitRoot, {
    ...options,
    selectedSkills: unionSkills,
  });

  return {
    ...res,
    requestedSkills: requested,
    addedSkills: newlyAdded,
    alreadyInstalledSkills: requested.filter((s) => current.includes(s)),
  };
}

export function removeSkills(targetDir, kitRoot, skillNames, options = {}) {
  const requested = [...new Set((skillNames || []).map((s) => String(s).trim()).filter(Boolean))];
  if (requested.length === 0) {
    throw new Error("Specify at least one skill name to remove (e.g., `orch-kit remove sk-arch`).");
  }

  const prevManifest = readManifest(targetDir);
  if (!prevManifest) {
    throw new Error(
      "No orch-kit manifest found (.agents/.orch-kit-manifest.json). Refusing to remove skills without ownership records."
    );
  }

  const available = listKitSkillNames(kitRoot);
  const availableSet = new Set(available);
  const current = getInstalledSkills(prevManifest, availableSet);
  const currentSet = new Set(current);

  const unmanagedOnDisk = [];
  const notInstalled = [];
  for (const name of requested) {
    if (!currentSet.has(name)) {
      if (fs.existsSync(path.join(targetDir, ".agents/skills", name))) {
        unmanagedOnDisk.push(name);
      } else {
        notInstalled.push(name);
      }
    }
  }

  if (unmanagedOnDisk.length > 0) {
    throw new Error(
      `Refusing to remove unmanaged user skill(s): ${unmanagedOnDisk.join(", ")}`
    );
  }
  if (notInstalled.length > 0) {
    throw new Error(
      `Skill(s) not currently installed: ${notInstalled.join(", ")}. Installed: ${current.join(", ") || "(none)"}`
    );
  }

  const removeSet = new Set(requested);
  const remaining = current.filter((s) => !removeSet.has(s));

  const res = syncKit(targetDir, kitRoot, {
    ...options,
    selectedSkills: remaining,
  });

  return {
    ...res,
    removedSkills: requested,
    remainingSkills: remaining,
  };
}
