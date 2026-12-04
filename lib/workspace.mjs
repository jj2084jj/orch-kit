import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { TX_DIR_REL_PATH, atomicWriteJson, toPosixPath } from "./manifest.mjs";
import { DEFAULT_TODO_LOCK_REL_PATH } from "./todo.mjs";

const SNAPSHOT_REL_PATH = ".agents/.readonly-snapshot.json";
const MAX_HASH_BYTES = 10 * 1024 * 1024; // Metadata-only hashing above 10MB to prevent OOM

const SNAPSHOT_IGNORE_DIRS = new Set([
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

const WORKSPACE_COPY_SKIP_DIRS = new Set([
  ".git",
  ".worktrees",
  ".orch-kit-tx",
]);

const HEAVY_BUILD_CACHE_DIRS = new Set([
  "target",
  ".next",
  "dist",
  "build",
  ".venv",
  "venv",
  "pgdata",
  ".cache",
  "coverage",
  "vendor",
  "__pycache__",
  ".turbo",
  ".nuxt",
  ".svelte-kit",
  ".parcel-cache",
  ".pytest_cache",
  ".mypy_cache",
]);

function isInsideDir(parentDir, childDir) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(childDir));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function copyTreeSafe(srcDir, destDir, options = {}) {
  const {
    skipNodeModules = false,
    symlinkNodeModules = false,
    skipHeavyCaches = true,
  } = options;
  const resolvedSrc = path.resolve(srcDir);
  const resolvedDest = path.resolve(destDir);

  if (resolvedSrc === resolvedDest) {
    throw new Error("Destination directory must be distinct from the source directory.");
  }

  fs.mkdirSync(resolvedDest, { recursive: true });
  const skippedHeavyDirs = [];

  function walk(curSrc, curDest) {
    for (const entry of fs.readdirSync(curSrc, { withFileTypes: true })) {
      const srcPath = path.join(curSrc, entry.name);
      const destPath = path.join(curDest, entry.name);

      // Avoid infinite recursion if destination lives inside sourceDir
      if (isInsideDir(srcPath, resolvedDest)) continue;

      if (WORKSPACE_COPY_SKIP_DIRS.has(entry.name)) continue;

      if (skipHeavyCaches && entry.isDirectory() && HEAVY_BUILD_CACHE_DIRS.has(entry.name)) {
        skippedHeavyDirs.push(toPosixPath(path.relative(resolvedSrc, srcPath)));
        continue;
      }

      if (entry.name === "node_modules") {
        if (skipNodeModules) continue;
        if (symlinkNodeModules) {
          fs.symlinkSync(srcPath, destPath, process.platform === "win32" ? "junction" : "dir");
          continue;
        }
      }

      if (entry.isSymbolicLink()) {
        const rawTarget = fs.readlinkSync(srcPath);
        const resolvedTarget = path.resolve(path.dirname(srcPath), rawTarget);
        // Only preserve symlinks whose target stays strictly within srcDir
        if (isInsideDir(resolvedSrc, resolvedTarget)) {
          fs.symlinkSync(rawTarget, destPath);
        }
      } else if (entry.isDirectory()) {
        fs.mkdirSync(destPath, { recursive: true });
        walk(srcPath, destPath);
      } else if (entry.isFile()) {
        fs.copyFileSync(srcPath, destPath);
      }
    }
  }

  walk(resolvedSrc, resolvedDest);
  return { skippedHeavyDirs: skippedHeavyDirs.sort() };
}

function chmodRecursiveReadOnly(rootDir) {
  const dirs = [];

  function walk(cur) {
    dirs.push(cur);
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        fs.chmodSync(full, 0o444);
      }
    }
  }

  walk(rootDir);

  // Lock directories bottom-up so child permissions are set before parents become non-writable
  for (let i = dirs.length - 1; i >= 0; i--) {
    fs.chmodSync(dirs[i], 0o555);
  }
}

function chmodRecursiveWritable(rootDir) {
  if (!fs.existsSync(rootDir)) return;
  const st = fs.lstatSync(rootDir);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    fs.chmodSync(rootDir, 0o755);
    for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
      const full = path.join(rootDir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        chmodRecursiveWritable(full);
      } else if (entry.isFile()) {
        fs.chmodSync(full, 0o644);
      }
    }
  } else if (st.isFile()) {
    fs.chmodSync(rootDir, 0o644);
  }
}

const RO_VIEW_MARKER = ".orch-kit-ro-view";

function assertSafeUserDestDir(resolvedSrc, resolvedDest, label) {
  if (resolvedSrc === resolvedDest) {
    throw new Error(`${label} must be separate from the source workspace (cannot run in-place).`);
  }
  if (isInsideDir(resolvedDest, resolvedSrc)) {
    throw new Error(
      `${label} cannot be a parent or ancestor directory of the source workspace: ${resolvedDest}`
    );
  }
  if (fs.existsSync(resolvedDest)) {
    const st = fs.lstatSync(resolvedDest);
    if (!st.isDirectory() || st.isSymbolicLink()) {
      throw new Error(`${label} already exists and is not a regular directory: ${resolvedDest}`);
    }
    const existing = fs.readdirSync(resolvedDest);
    if (existing.length > 0) {
      throw new Error(
        `${label} is not empty (${existing.length} entry/entries): ${resolvedDest}. Refusing to delete or overwrite existing files; pass a new or empty directory.`
      );
    }
  }
}

export function prepareReadOnlyView(sourceDir, options = {}) {
  const resolvedSrc = path.resolve(sourceDir);
  if (!fs.existsSync(resolvedSrc)) {
    throw new Error(`Source directory does not exist: ${resolvedSrc}`);
  }

  const isTemp = !options.outDir;
  const outDir = options.outDir
    ? path.resolve(options.outDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), "orch-kit-ro-"));

  if (!isTemp) {
    assertSafeUserDestDir(resolvedSrc, outDir, "Read-only view directory");
  }

  // Never symlink node_modules into a read-only review view so nothing can escape back into sourceDir
  copyTreeSafe(resolvedSrc, outDir, {
    skipNodeModules: true,
    symlinkNodeModules: false,
  });
  fs.writeFileSync(
    path.join(outDir, RO_VIEW_MARKER),
    JSON.stringify({ createdBy: "orch-kit", sourceDir: resolvedSrc, createdAt: new Date().toISOString() }) + "\n",
    "utf8"
  );
  chmodRecursiveReadOnly(outDir);

  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  const isWindows = process.platform === "win32";
  const osEnforced = !isRoot && !isWindows;
  let warning = null;
  if (isRoot) {
    warning =
      "Running as UID 0 (root): POSIX chmod read-only bits may not block root writes; use a read-only mount or non-root user.";
  } else if (isWindows) {
    warning =
      "Running on Windows: POSIX chmod does not block directory writes; use Windows ACLs or a read-only container mount for strict enforcement.";
  }
  return {
    sourceDir: resolvedSrc,
    readOnlyDir: outDir,
    isTemp,
    osEnforced,
    warning,
  };
}

export function cleanupReadOnlyView(dirPath) {
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved)) return false;
  const markerPath = path.join(resolved, RO_VIEW_MARKER);
  if (!fs.existsSync(markerPath)) {
    throw new Error(
      `Refusing to remove directory without ${RO_VIEW_MARKER} marker: ${resolved}. Only orch-kit read-only views can be removed via verify-env cleanup.`
    );
  }
  chmodRecursiveWritable(resolved);
  fs.rmSync(resolved, { recursive: true, force: true });
  return true;
}

export function runInReadOnlyView(sourceDir, command, options = {}) {
  const { keepDir = false, outDir = null, stdio = "pipe" } = options;
  const view = prepareReadOnlyView(sourceDir, { outDir });

  try {
    const res = spawnSync(command, {
      cwd: view.readOnlyDir,
      shell: true,
      encoding: "utf8",
      stdio,
      env: {
        ...process.env,
        ORCH_KIT_READONLY_VIEW: "1",
        ORCH_KIT_SOURCE_DIR: view.sourceDir,
        ORCH_KIT_WORKDIR: view.readOnlyDir,
      },
    });
    const exitCode = typeof res.status === "number" ? res.status : 1;
    return {
      ok: exitCode === 0,
      exitCode,
      stdout: res.stdout || "",
      stderr: res.stderr || "",
      sourceDir: view.sourceDir,
      readOnlyDir: !view.isTemp || keepDir ? view.readOnlyDir : null,
      osEnforced: view.osEnforced,
      warning: view.warning,
    };
  } finally {
    if (view.isTemp && !keepDir) {
      cleanupReadOnlyView(view.readOnlyDir);
    }
  }
}

export function prepareWritableBuildDir(sourceDir, options = {}) {
  const { workdir = null, symlinkNodeModules = true } = options;
  const resolvedSrc = path.resolve(sourceDir);
  if (!fs.existsSync(resolvedSrc)) {
    throw new Error(`Source directory does not exist: ${resolvedSrc}`);
  }

  const isTemp = !workdir;
  const buildDir = workdir
    ? path.resolve(workdir)
    : fs.mkdtempSync(path.join(os.tmpdir(), "orch-kit-build-"));

  if (!isTemp) {
    assertSafeUserDestDir(resolvedSrc, buildDir, "Isolated build workdir");
  }

  const { skippedHeavyDirs } = copyTreeSafe(resolvedSrc, buildDir, {
    skipNodeModules: !symlinkNodeModules,
    symlinkNodeModules,
    skipHeavyCaches: true,
  });

  return {
    sourceDir: resolvedSrc,
    buildDir,
    isTemp,
    skippedHeavyDirs,
    nodeModulesLinked: Boolean(symlinkNodeModules && fs.existsSync(path.join(resolvedSrc, "node_modules"))),
  };
}

function computeWorkspaceHashes(dir) {
  const hashes = {};
  function walk(cur) {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      if (SNAPSHOT_IGNORE_DIRS.has(entry.name)) continue;
      const full = path.join(cur, entry.name);
      const rel = toPosixPath(path.relative(dir, full));
      if (
        rel === SNAPSHOT_REL_PATH ||
        rel === ".agents/.gate-evidence.json" ||
        rel === DEFAULT_TODO_LOCK_REL_PATH ||
        rel === TX_DIR_REL_PATH ||
        rel.startsWith(`${TX_DIR_REL_PATH}/`)
      ) {
        continue;
      }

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

function getAuditScopeMetadata() {
  return {
    enforcement: "post-hoc-audit",
    ignored_dirs: [...SNAPSHOT_IGNORE_DIRS].sort(),
    metadata_only_threshold_bytes: MAX_HASH_BYTES,
  };
}

export function saveWorkspaceSnapshot(dir) {
  const snapPath = path.join(dir, SNAPSHOT_REL_PATH);
  const hashes = computeWorkspaceHashes(dir);
  atomicWriteJson(snapPath, hashes);
  return {
    ok: true,
    command: "gate --snapshot",
    snapshot_path: snapPath,
    file_count: Object.keys(hashes).length,
    audit_scope: getAuditScopeMetadata(),
    message: `Saved workspace change-audit snapshot (${Object.keys(hashes).length} files)`,
  };
}

export function auditWorkspaceChanges(dir) {
  const snapPath = path.join(dir, SNAPSHOT_REL_PATH);
  if (!fs.existsSync(snapPath)) {
    return {
      ok: false,
      command: "gate --verify-readonly",
      audit_scope: getAuditScopeMetadata(),
      message: "Workspace audit snapshot not found.",
      fix_hint: "Run `orch-kit gate --snapshot` first.",
    };
  }

  const before = JSON.parse(fs.readFileSync(snapPath, "utf8"));
  const after = computeWorkspaceHashes(dir);
  const added = [];
  const changed = [];
  const deleted = [];

  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[k] === after[k]) continue;
    if (!(k in before)) added.push(k);
    else if (!(k in after)) deleted.push(k);
    else changed.push(k);
  }

  added.sort();
  changed.sort();
  deleted.sort();
  const modified = [...new Set([...added, ...changed, ...deleted])].sort();

  if (modified.length > 0) {
    return {
      ok: false,
      command: "gate --verify-readonly",
      modified,
      added,
      changed,
      deleted,
      audit_scope: getAuditScopeMetadata(),
      message: `Workspace change audit detected ${modified.length} changed path(s): ${modified.join(", ")}`,
      fix_hint:
        "Run read-only reviews inside `orch-kit verify-env run-ro` and run builds inside `orch-kit gate --isolated` (or revert unexpected source edits).",
    };
  }

  return {
    ok: true,
    command: "gate --verify-readonly",
    modified: [],
    added: [],
    changed: [],
    deleted: [],
    audit_scope: getAuditScopeMetadata(),
    message: "Workspace change audit passed (0 added, 0 modified, 0 deleted)",
  };
}
