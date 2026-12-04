import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MANIFEST_SCHEMA_VERSION = 1;
export const MANIFEST_REL_PATH = ".agents/.orch-kit-manifest.json";
export const TX_DIR_REL_PATH = ".agents/.orch-kit-tx";
export const TX_JOURNAL_REL_PATH = ".agents/.orch-kit-tx/journal.json";

export function parseCsvList(values) {
  if (!values) return [];
  const items = Array.isArray(values) ? values : [values];
  const out = [];
  for (const item of items) {
    for (const part of String(item).split(",")) {
      const trimmed = part.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return [...new Set(out)];
}

export function getInstalledSkills(manifest, availableSet = null) {
  if (!manifest) return [];
  if (Array.isArray(manifest.installedSkills)) {
    const list = availableSet
      ? manifest.installedSkills.filter((s) => availableSet.has(s))
      : manifest.installedSkills;
    return [...new Set(list)].sort();
  }
  const found = new Set();
  for (const relPath of Object.keys(manifest.entries || {})) {
    const match = relPath.match(/^\.agents\/skills\/([^/]+)\//);
    if (match && (!availableSet || availableSet.has(match[1]))) {
      found.add(match[1]);
    }
  }
  return [...found].sort();
}

export function toPosixPath(relPath) {
  return relPath.split(path.sep).join("/");
}

export function resolveSafeTargetPath(targetDir, relPosixPath) {
  if (!relPosixPath || relPosixPath.startsWith("/") || relPosixPath.includes("\0")) {
    throw new Error(`Invalid manifest path: ${relPosixPath}`);
  }
  const normalized = path.posix.normalize(relPosixPath);
  if (normalized === "." || normalized === ".." || normalized.startsWith("../")) {
    throw new Error(`Manifest path escapes target directory: ${relPosixPath}`);
  }
  const root = path.resolve(targetDir);
  const abs = path.resolve(root, normalized.split("/").join(path.sep));
  const relBack = path.relative(root, abs);
  if (relBack.startsWith("..") || path.isAbsolute(relBack)) {
    throw new Error(`Path escapes target directory boundary: ${relPosixPath}`);
  }
  return abs;
}

export function hashBuffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function hashFile(absPath) {
  return hashBuffer(fs.readFileSync(absPath));
}

export function atomicWriteFile(destPath, content, encoding = "utf8") {
  const dir = path.dirname(destPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpName = `.${path.basename(destPath)}.orch-kit-tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  const tmpPath = path.join(dir, tmpName);
  try {
    if (Buffer.isBuffer(content)) {
      fs.writeFileSync(tmpPath, content);
    } else {
      fs.writeFileSync(tmpPath, content, encoding);
    }
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function atomicWriteJson(destPath, data) {
  atomicWriteFile(destPath, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function validateManifestObject(obj, sourceLabel = MANIFEST_REL_PATH) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error(`Invalid manifest format (${sourceLabel}): expected a JSON object.`);
  }
  if (obj.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported manifest schema version (${sourceLabel}): ${String(obj.schemaVersion)}`
    );
  }
  if (!obj.entries || typeof obj.entries !== "object" || Array.isArray(obj.entries)) {
    throw new Error(`Missing or invalid manifest entries field (${sourceLabel}).`);
  }
  for (const [relPath, entry] of Object.entries(obj.entries)) {
    if (!entry || typeof entry !== "object") {
      throw new Error(`Invalid manifest entry (${relPath}).`);
    }
    if (entry.type === "file") {
      if (typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
        throw new Error(`Invalid file SHA-256 hash in manifest (${relPath}).`);
      }
    } else if (entry.type === "symlink") {
      if (typeof entry.target !== "string" || entry.target.length === 0) {
        throw new Error(`Invalid symlink target in manifest (${relPath}).`);
      }
    } else {
      throw new Error(`Unknown manifest entry type (${relPath}: ${String(entry.type)}).`);
    }
  }
  if (obj.installedSkills !== undefined) {
    if (
      !Array.isArray(obj.installedSkills) ||
      obj.installedSkills.some((s) => typeof s !== "string" || !s.trim())
    ) {
      throw new Error(`Invalid manifest installedSkills field (${sourceLabel}).`);
    }
  }
  return obj;
}

export function readManifest(targetDir) {
  const manifestPath = path.join(targetDir, MANIFEST_REL_PATH);
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (err) {
    throw new Error(`Failed to parse manifest JSON (${MANIFEST_REL_PATH}): ${err.message}`);
  }
  return validateManifestObject(parsed, MANIFEST_REL_PATH);
}

export function readTransactionJournal(targetDir) {
  const journalPath = path.join(targetDir, TX_JOURNAL_REL_PATH);
  if (!fs.existsSync(journalPath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(journalPath, "utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return { corrupt: true, rawPath: journalPath };
  }
}

export function createManifest({
  kitName,
  kitVersion,
  claudeSkillsMode,
  installedSkills = null,
  entries,
}) {
  const sortedEntries = {};
  for (const key of Object.keys(entries).sort()) {
    sortedEntries[key] = entries[key];
  }
  const manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    kitName,
    kitVersion,
    updatedAt: new Date().toISOString(),
    claudeSkillsMode,
  };
  if (Array.isArray(installedSkills)) {
    manifest.installedSkills = [...new Set(installedSkills)].sort();
  }
  manifest.entries = sortedEntries;
  return manifest;
}
