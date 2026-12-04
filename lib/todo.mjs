import fs from "node:fs";
import path from "node:path";
import {
  getChangedFilesAgainstBase,
  getWorktreeChangedFiles,
  resolveDefaultBaseRef,
} from "./gate.mjs";
import { atomicWriteFile, atomicWriteJson, hashBuffer, parseCsvList, toPosixPath } from "./manifest.mjs";

const TODO_LOCK_SCHEMA_VERSION = 1;
export const DEFAULT_TODO_LOCK_REL_PATH = ".agents/.todo-lock.json";

const PLACEHOLDER_EVIDENCE = new Set([
  "",
  "-",
  "tbd",
  "todo",
  "none",
  "n/a",
  "na",
  "done",
  "ok",
  "pending",
]);

function normalizeId(raw) {
  return String(raw ?? "").trim();
}

function isMeaningfulEvidence(raw) {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (trimmed.length < 3) return false;
  return !PLACEHOLDER_EVIDENCE.has(trimmed.toLowerCase());
}

/**
 * Parse a markdown TODO spec for locking requirements.
 * Supported item formats:
 *   - [ ] [1] Summary text | acceptance: Acceptance criteria | scope: path1, path2
 *   - [ ] [REQ-1] Summary text | acceptance: Acceptance criteria
 */
function parseMarkdownLockSpec(content) {
  const lines = content.split(/\r?\n/);
  const items = [];
  const nonGoals = [];
  const forbiddenPaths = [];
  const allowedPaths = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const ngMatch = line.match(/^\s*(?:-\s*)?(?:\[non-goal\]\s*|non[- ]?goal\s*:\s*)(.+)$/i);
    if (ngMatch) {
      const val = ngMatch[1].trim();
      if (val) nonGoals.push(val);
      continue;
    }

    const forbMatch = line.match(
      /^\s*(?:-\s*)?(?:forbidden(?:[_ -]?paths?)?|do[- ]?not[- ]?modify)\s*:\s*(.+)$/i
    );
    if (forbMatch) {
      for (const p of forbMatch[1].split(",")) {
        const trimmed = p.trim();
        if (trimmed) forbiddenPaths.push(trimmed);
      }
      continue;
    }

    const allowMatch = line.match(/^\s*(?:-\s*)?allowed(?:[_ -]?paths?)?\s*:\s*(.+)$/i);
    if (allowMatch) {
      for (const p of allowMatch[1].split(",")) {
        const trimmed = p.trim();
        if (trimmed) allowedPaths.push(trimmed);
      }
      continue;
    }

    const match = line.match(/^\s*-\s*(?:\[\s*[ xX\/!bB]?\s*\]\s*)?\[([^\]]+)\]\s*(.+)$/);
    if (!match) continue;

    const id = normalizeId(match[1]);
    const rest = match[2].trim();
    const segments = rest.split("|").map((s) => s.trim());
    const summary = segments[0] || "";

    let acceptance = "";
    let scopePaths = [];

    for (let s = 1; s < segments.length; s++) {
      const seg = segments[s];
      const accMatch = seg.match(/^acceptance\s*:\s*(.+)$/i);
      if (accMatch) {
        acceptance = accMatch[1].trim();
        continue;
      }
      const scopeMatch = seg.match(/^(?:scope|scope_paths|scopePaths)\s*:\s*(.+)$/i);
      if (scopeMatch) {
        scopePaths = scopeMatch[1]
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean);
      }
    }

    // Also allow indented child bullets: "  - acceptance: ..." / "  - scope: ..."
    let j = i + 1;
    while (j < lines.length && /^\s{2,}-\s+/.test(lines[j])) {
      const child = lines[j].replace(/^\s+-\s+/, "").trim();
      const accMatch = child.match(/^acceptance\s*:\s*(.+)$/i);
      if (accMatch && !acceptance) acceptance = accMatch[1].trim();
      const scopeMatch = child.match(/^(?:scope|scope_paths|scopePaths)\s*:\s*(.+)$/i);
      if (scopeMatch && scopePaths.length === 0) {
        scopePaths = scopeMatch[1]
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean);
      }
      j++;
    }

    items.push({ id, summary, acceptance, scopePaths });
  }

  return { items, nonGoals, forbiddenPaths, allowedPaths };
}

export function createTodoLock(sourcePath, options = {}) {
  const { outPath = null, requestFile = null, targetDir = process.cwd() } = options;
  const fullSource = path.resolve(targetDir, sourcePath);
  if (!fs.existsSync(fullSource)) {
    return {
      ok: false,
      command: "todo lock",
      message: `Requirement source file not found: ${fullSource}`,
      fix_hint: "Pass an existing JSON or Markdown requirement spec via --from <path>.",
    };
  }

  const rawText = fs.readFileSync(fullSource, "utf8");
  let rawItems = [];
  let nonGoals = [];
  let forbiddenPaths = [];
  let explicitAllowedPaths = [];
  let requestText = null;

  if (fullSource.endsWith(".json")) {
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      return {
        ok: false,
        command: "todo lock",
        message: `Failed to parse requirement spec JSON: ${err.message}`,
        fix_hint: "Fix JSON syntax errors in the requirement spec file.",
      };
    }
    if (Array.isArray(parsed)) {
      rawItems = parsed;
    } else if (parsed && typeof parsed === "object" && Array.isArray(parsed.items)) {
      rawItems = parsed.items;
      if (typeof parsed.request === "string") requestText = parsed.request;
      if (Array.isArray(parsed.nonGoals)) nonGoals = parsed.nonGoals;
      else if (Array.isArray(parsed.non_goals)) nonGoals = parsed.non_goals;
      if (Array.isArray(parsed.forbiddenPaths)) forbiddenPaths = parsed.forbiddenPaths;
      else if (Array.isArray(parsed.forbidden_paths)) forbiddenPaths = parsed.forbidden_paths;
      if (Array.isArray(parsed.allowedPaths)) explicitAllowedPaths = parsed.allowedPaths;
      else if (Array.isArray(parsed.allowed_paths)) explicitAllowedPaths = parsed.allowed_paths;
    } else {
      return {
        ok: false,
        command: "todo lock",
        message: "Invalid JSON requirement spec: expected an array or { items: [...] }.",
        fix_hint: "Provide items with { id, summary, acceptance }.",
      };
    }
  } else {
    const parsedMd = parseMarkdownLockSpec(rawText);
    rawItems = parsedMd.items;
    nonGoals = parsedMd.nonGoals;
    forbiddenPaths = parsedMd.forbiddenPaths;
    explicitAllowedPaths = parsedMd.allowedPaths;
  }

  if (requestFile) {
    const fullReq = path.resolve(targetDir, requestFile);
    if (!fs.existsSync(fullReq)) {
      return {
        ok: false,
        command: "todo lock",
        message: `Request file not found: ${fullReq}`,
        fix_hint: "Provide an existing file path via --request-file <path>.",
      };
    }
    requestText = fs.readFileSync(fullReq, "utf8");
  }

  if (rawItems.length === 0) {
    return {
      ok: false,
      command: "todo lock",
      message: `No requirements found in ${fullSource}.`,
      fix_hint:
        "Add at least one requirement item using '- [ ] [1] Summary | acceptance: Criteria' or JSON items[].",
    };
  }

  const seenIds = new Set();
  const duplicateIds = [];
  const invalidItems = [];
  const normalizedItems = [];

  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i];
    if (!raw || typeof raw !== "object") {
      invalidItems.push({ index: i, reason: "Item must be an object" });
      continue;
    }
    const id = normalizeId(raw.id);
    const summary = String(raw.summary ?? "").trim();
    const acceptance = String(raw.acceptance ?? "").trim();
    const scopePaths = Array.isArray(raw.scopePaths)
      ? raw.scopePaths.map((p) => String(p).trim()).filter(Boolean)
      : Array.isArray(raw.scope_paths)
        ? raw.scope_paths.map((p) => String(p).trim()).filter(Boolean)
        : [];

    if (!id) {
      invalidItems.push({ index: i, reason: "Missing requirement id" });
      continue;
    }
    if (seenIds.has(id)) {
      duplicateIds.push(id);
      continue;
    }
    seenIds.add(id);

    if (!summary) {
      invalidItems.push({ id, reason: "Missing requirement summary" });
      continue;
    }
    if (!acceptance) {
      invalidItems.push({ id, reason: "Missing acceptance criteria" });
      continue;
    }

    normalizedItems.push({ id, summary, acceptance, scopePaths });
  }

  if (duplicateIds.length > 0 || invalidItems.length > 0) {
    return {
      ok: false,
      command: "todo lock",
      duplicate_ids: [...new Set(duplicateIds)],
      invalid_items: invalidItems,
      message: `Invalid requirement spec (${duplicateIds.length} duplicate ID(s), ${invalidItems.length} invalid item(s))`,
      fix_hint: "Ensure every locked requirement has a unique id, non-empty summary, and acceptance criteria.",
    };
  }

  const normalizedNonGoals = [...new Set(nonGoals.map((s) => String(s).trim()).filter(Boolean))];
  const normalizedForbidden = [
    ...new Set(forbiddenPaths.map((p) => normalizeRelPattern(p)).filter(Boolean)),
  ];
  const normalizedAllowed = [
    ...new Set(
      [
        ...explicitAllowedPaths,
        ...normalizedItems.flatMap((it) => it.scopePaths),
      ]
        .map((p) => normalizeRelPattern(p))
        .filter(Boolean)
    ),
  ];

  const lockObj = {
    schemaVersion: TODO_LOCK_SCHEMA_VERSION,
    lockedAt: new Date().toISOString(),
    requestDigest: requestText !== null ? hashBuffer(Buffer.from(requestText, "utf8")) : null,
    expectedCount: normalizedItems.length,
    nonGoals: normalizedNonGoals,
    forbiddenPaths: normalizedForbidden,
    allowedPaths: normalizedAllowed,
    items: normalizedItems,
  };

  const resolvedOut = path.resolve(targetDir, outPath || DEFAULT_TODO_LOCK_REL_PATH);
  atomicWriteJson(resolvedOut, lockObj);

  return {
    ok: true,
    command: "todo lock",
    lock_path: resolvedOut,
    expected_count: normalizedItems.length,
    ids: normalizedItems.map((it) => it.id),
    non_goals: normalizedNonGoals,
    forbidden_paths: normalizedForbidden,
    allowed_paths: normalizedAllowed,
    request_digest: lockObj.requestDigest,
    message: `Locked ${normalizedItems.length} requirement(s) to ${resolvedOut}`,
  };
}

export function loadTodoLock(lockPath, targetDir = process.cwd()) {
  const full = path.resolve(targetDir, lockPath);
  if (!fs.existsSync(full)) {
    throw new Error(`TODO lock file not found: ${full}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(full, "utf8"));
  } catch (err) {
    throw new Error(`Failed to parse TODO lock JSON (${full}): ${err.message}`);
  }
  if (!parsed || typeof parsed !== "object" || parsed.schemaVersion !== TODO_LOCK_SCHEMA_VERSION) {
    throw new Error(`Unsupported or invalid TODO lock schema (${full}).`);
  }
  if (!Array.isArray(parsed.items) || parsed.items.length === 0) {
    throw new Error(`TODO lock file contains zero requirements (${full}).`);
  }
  const ids = new Set();
  for (const item of parsed.items) {
    const id = normalizeId(item?.id);
    if (!id || ids.has(id)) {
      throw new Error(`TODO lock file has missing or duplicate requirement ID (${full}).`);
    }
    ids.add(id);
  }
  return { path: full, ...parsed };
}

function parseMarkdownReport(content) {
  const lines = content.split(/\r?\n/);
  const entries = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const cbMatch = line.match(/^\s*-\s*\[\s*([ xX\/!bB])\s*\]\s*(.*)$/);
    if (!cbMatch) continue;

    const mark = cbMatch[1];
    const rest = cbMatch[2].trim();

    let status = "pending";
    if (mark === "x" || mark === "X") status = "done";
    else if (mark === "/") status = "in_progress";
    else if (mark === "!" || mark === "b" || mark === "B") status = "blocked";

    let id = null;
    let body = rest;
    const idMatch = rest.match(/^\[([^\]]+)\]\s*(.*)$/);
    if (idMatch) {
      id = normalizeId(idMatch[1]);
      body = idMatch[2].trim();
    }

    const segments = body.split("|").map((s) => s.trim());
    let evidence = null;
    let blockedReason = null;

    for (let s = 1; s < segments.length; s++) {
      const seg = segments[s];
      const evMatch = seg.match(/^evidence\s*:\s*(.*)$/i);
      if (evMatch) {
        evidence = evMatch[1].trim();
        continue;
      }
      const blkMatch = seg.match(/^blocked(?:\s*reason)?\s*:\s*(.*)$/i);
      if (blkMatch) {
        status = "blocked";
        blockedReason = blkMatch[1].trim();
        continue;
      }
      const stMatch = seg.match(/^status\s*:\s*(done|pending|in_progress|blocked)$/i);
      if (stMatch) {
        status = stMatch[1].toLowerCase();
      }
    }

    // Also inspect indented child lines for evidence or blocked reason
    let j = i + 1;
    while (j < lines.length && /^\s{2,}-\s+/.test(lines[j])) {
      const child = lines[j].replace(/^\s+-\s+/, "").trim();
      const evMatch = child.match(/^evidence\s*:\s*(.*)$/i);
      if (evMatch && evidence === null) evidence = evMatch[1].trim();
      const blkMatch = child.match(/^blocked(?:\s*reason)?\s*:\s*(.*)$/i);
      if (blkMatch) {
        status = "blocked";
        if (blockedReason === null) blockedReason = blkMatch[1].trim();
      }
      j++;
    }

    entries.push({
      line: i + 1,
      id,
      status,
      evidence,
      blockedReason,
      text: line.trim(),
    });
  }

  return entries;
}

function parseJsonReport(content) {
  const parsed = JSON.parse(content);
  const items = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray(parsed.items)
      ? parsed.items
      : null;
  if (!items) {
    throw new Error("Invalid JSON TODO report: expected an array or { items: [...] }.");
  }

  const validStatuses = new Set(["done", "pending", "in_progress", "blocked"]);
  return items.map((item, idx) => {
    const status = String(item?.status ?? "pending").trim().toLowerCase();
    return {
      line: idx + 1,
      id: item?.id !== undefined && item?.id !== null ? normalizeId(item.id) : null,
      status: validStatuses.has(status) ? status : "invalid",
      evidence: typeof item?.evidence === "string" ? item.evidence.trim() : null,
      blockedReason:
        typeof item?.blockedReason === "string"
          ? item.blockedReason.trim()
          : typeof item?.blocked_reason === "string"
            ? item.blocked_reason.trim()
            : null,
      text: item?.summary || item?.id || `item[${idx}]`,
    };
  });
}

const EVIDENCE_FILE_EXTENSIONS = new Set([
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "json", "md", "mdx",
  "yml", "yaml", "toml", "txt", "py", "go", "rs", "java", "kt",
  "rb", "php", "c", "cc", "cpp", "h", "hpp", "cs", "swift",
  "css", "scss", "less", "html", "htm", "xml", "sql", "sh", "bash", "zsh",
]);

export function extractEvidenceFilePaths(raw) {
  if (typeof raw !== "string" || !raw.trim()) return [];
  const withoutUrls = raw.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ");
  const found = [];
  const tokens = withoutUrls.split(/[\s,;()[\]{}'"`]+/);
  for (const rawTok of tokens) {
    if (!rawTok) continue;
    const tok = rawTok
      .replace(/#L\d+(?:-L?\d+)?$/i, "")
      .replace(/:\d+(?:-\d+)?(?::\d+)?$/, "")
      .replace(/[.:]+$/, "");
    if (!tok || tok.startsWith("@") || tok.startsWith("-") || tok.startsWith("/")) continue;
    if (/[*?<>|]/.test(tok)) continue;

    const hasSlash = tok.includes("/") || tok.includes("\\");
    const isBareTestFile = !hasSlash && /\.(?:test|spec)\.[a-z0-9]{1,8}$/i.test(tok);
    if (!hasSlash && !isBareTestFile) continue;

    const normalized = normalizeRelPattern(tok);
    if (!normalized || normalized.startsWith("..")) continue;
    const extMatch = normalized.match(/\.([a-z0-9]{1,8})$/i);
    if (!extMatch || !EVIDENCE_FILE_EXTENSIONS.has(extMatch[1].toLowerCase())) continue;
    found.push({ ref: normalized, bareTest: isBareTestFile });
  }
  const seen = new Set();
  return found.filter((item) => {
    if (seen.has(item.ref)) return false;
    seen.add(item.ref);
    return true;
  });
}

function evidenceFileExists(targetDir, item) {
  if (!item.bareTest) {
    return fs.existsSync(path.resolve(targetDir, item.ref));
  }
  const candidates = [
    item.ref,
    path.posix.join("tests", item.ref),
    path.posix.join("test", item.ref),
    path.posix.join("__tests__", item.ref),
  ];
  return candidates.some((rel) => fs.existsSync(path.resolve(targetDir, rel)));
}

export function verifyTodoReport(todoPath, options = {}) {
  const {
    lockPath = null,
    expectCount = null,
    targetDir = process.cwd(),
    verifyEvidencePaths = true,
  } = options;
  const full = path.resolve(targetDir, todoPath);

  if (!fs.existsSync(full)) {
    return {
      ok: false,
      command: "gate --todo",
      message: `TODO file not found: ${full}`,
      fix_hint: "Pass an existing TODO Markdown or JSON report path via --todo <path>.",
    };
  }

  let lock = null;
  if (lockPath) {
    try {
      lock = loadTodoLock(lockPath, targetDir);
    } catch (err) {
      return {
        ok: false,
        command: "gate --todo",
        message: err.message,
        fix_hint: "Create a valid lock file using `orch-kit todo lock --from <spec> --out <lock.json>`.",
      };
    }
  }

  const rawText = fs.readFileSync(full, "utf8");
  let entries;
  try {
    entries = full.endsWith(".json") ? parseJsonReport(rawText) : parseMarkdownReport(rawText);
  } catch (err) {
    return {
      ok: false,
      command: "gate --todo",
      message: `Failed to parse TODO report (${full}): ${err.message}`,
      fix_hint: "Ensure the TODO report is valid Markdown checkboxes or valid JSON.",
    };
  }

  if (entries.length === 0) {
    return {
      ok: false,
      command: "gate --todo",
      message: `No TODO items found in: ${full}`,
      fix_hint: "Add a 1:1 TODO checklist using '- [x] [1] ... | evidence: ...' or JSON items[].",
    };
  }

  const seenIds = new Set();
  const duplicateIds = [];
  const missingIdLines = [];
  const invalidStatusItems = [];
  const unchecked = [];
  const blockedItems = [];
  const byId = new Map();
  let checkedCount = 0;

  for (const entry of entries) {
    if (entry.status === "invalid") {
      invalidStatusItems.push({ line: entry.line, id: entry.id, text: entry.text });
    } else if (entry.status === "done") {
      checkedCount++;
    } else if (entry.status === "blocked") {
      blockedItems.push({
        line: entry.line,
        id: entry.id,
        reason: entry.blockedReason || null,
        text: entry.text,
      });
    } else {
      unchecked.push({ line: entry.line, id: entry.id, status: entry.status, text: entry.text });
    }

    if (entry.id) {
      if (seenIds.has(entry.id)) {
        duplicateIds.push(entry.id);
      } else {
        seenIds.add(entry.id);
        byId.set(entry.id, entry);
      }
    } else if (lock) {
      missingIdLines.push({ line: entry.line, text: entry.text });
    }
  }

  // Strict locked reconciliation mode
  if (lock) {
    const lockedIds = lock.items.map((it) => it.id);
    const lockedIdSet = new Set(lockedIds);

    const missingIds = lockedIds.filter((id) => !byId.has(id));
    const unexpectedIds = [...seenIds].filter((id) => !lockedIdSet.has(id));
    const missingEvidenceIds = [];
    const missingEvidencePaths = [];
    const incompleteIds = [];
    const blockedIds = [];
    const reconciliation = [];

    for (const locked of lock.items) {
      const rep = byId.get(locked.id);
      if (!rep) {
        reconciliation.push({
          id: locked.id,
          summary: locked.summary,
          acceptance: locked.acceptance,
          status: "missing",
          evidence: null,
        });
        continue;
      }

      if (rep.status === "done" && !isMeaningfulEvidence(rep.evidence)) {
        missingEvidenceIds.push(locked.id);
      } else if (rep.status === "done" && verifyEvidencePaths) {
        const citedPaths = extractEvidenceFilePaths(rep.evidence);
        for (const cited of citedPaths) {
          if (!evidenceFileExists(targetDir, cited)) {
            missingEvidencePaths.push({ id: locked.id, path: cited.ref });
          }
        }
      } else if (rep.status === "blocked") {
        blockedIds.push(locked.id);
      } else if (rep.status !== "done") {
        incompleteIds.push(locked.id);
      }

      reconciliation.push({
        id: locked.id,
        summary: locked.summary,
        acceptance: locked.acceptance,
        status: rep.status,
        evidence: rep.evidence,
        ...(rep.blockedReason ? { blockedReason: rep.blockedReason } : {}),
      });
    }

    const expectedTotal =
      typeof expectCount === "number" && !Number.isNaN(expectCount)
        ? expectCount
        : lock.items.length;
    const countMismatch =
      typeof expectCount === "number" && !Number.isNaN(expectCount) && lock.items.length !== expectCount;

    const problems = [];
    if (countMismatch) problems.push(`expected ${expectedTotal} locked item(s), lock has ${lock.items.length}`);
    if (missingIds.length > 0) problems.push(`missing IDs: ${missingIds.join(", ")}`);
    if (unexpectedIds.length > 0) problems.push(`unexpected IDs: ${unexpectedIds.join(", ")}`);
    if (duplicateIds.length > 0) problems.push(`duplicate IDs: ${[...new Set(duplicateIds)].join(", ")}`);
    if (missingIdLines.length > 0) problems.push(`${missingIdLines.length} item(s) without [ID]`);
    if (invalidStatusItems.length > 0) problems.push(`${invalidStatusItems.length} item(s) with invalid status`);
    if (incompleteIds.length > 0) problems.push(`incomplete IDs: ${incompleteIds.join(", ")}`);
    if (blockedIds.length > 0) problems.push(`blocked IDs: ${blockedIds.join(", ")}`);
    if (missingEvidenceIds.length > 0) problems.push(`missing evidence for IDs: ${missingEvidenceIds.join(", ")}`);
    if (missingEvidencePaths.length > 0) {
      problems.push(
        `nonexistent evidence path(s): ${missingEvidencePaths.map((m) => `[${m.id}] ${m.path}`).join(", ")}`
      );
    }

    if (problems.length > 0) {
      return {
        ok: false,
        command: "gate --todo",
        lock_verified: true,
        lock_path: lock.path,
        expected_count: expectedTotal,
        reported_count: entries.length,
        checked_count: checkedCount,
        missing_ids: missingIds,
        unexpected_ids: unexpectedIds,
        duplicate_ids: [...new Set(duplicateIds)],
        incomplete_ids: incompleteIds,
        blocked_ids: blockedIds,
        missing_evidence_ids: missingEvidenceIds,
        missing_evidence_paths: missingEvidencePaths,
        reconciliation,
        message: `1:1 TODO gate failed (${problems.join("; ")})`,
        fix_hint:
          "Reconcile every locked requirement ID, resolve all blocked/pending items, and cite concrete existing files or observed command output as completion evidence.",
      };
    }

    return {
      ok: true,
      command: "gate --todo",
      lock_verified: true,
      lock_path: lock.path,
      expected_count: lock.items.length,
      checked_count: checkedCount,
      reconciliation,
      message: `1:1 TODO gate passed (${checkedCount}/${lock.items.length} locked requirements verified with evidence)`,
    };
  }

  // Unlocked baseline mode (still enforces no duplicates, no blocked, no unchecked, and optional --expect)
  const baselineProblems = [];
  if (duplicateIds.length > 0) {
    baselineProblems.push(`duplicate IDs: ${[...new Set(duplicateIds)].join(", ")}`);
  }
  if (invalidStatusItems.length > 0) {
    baselineProblems.push(`${invalidStatusItems.length} item(s) with invalid status`);
  }
  if (unchecked.length > 0) {
    baselineProblems.push(`${unchecked.length} incomplete item(s)`);
  }
  if (blockedItems.length > 0) {
    baselineProblems.push(`${blockedItems.length} blocked item(s)`);
  }
  if (typeof expectCount === "number" && !Number.isNaN(expectCount) && entries.length !== expectCount) {
    baselineProblems.push(`expected ${expectCount} item(s), found ${entries.length}`);
  }

  if (baselineProblems.length > 0) {
    return {
      ok: false,
      command: "gate --todo",
      lock_verified: false,
      checked_count: checkedCount,
      unchecked,
      blocked: blockedItems,
      duplicate_ids: [...new Set(duplicateIds)],
      message: `1:1 TODO gate failed (${baselineProblems.join("; ")})`,
      fix_hint:
        "Complete all unchecked items, resolve blocked items, remove duplicate IDs, and pass --lock <file> for strict requirement reconciliation.",
    };
  }

  return {
    ok: true,
    command: "gate --todo",
    lock_verified: false,
    checked_count: checkedCount,
    advisory: "Pass --lock <file> to enforce locked requirement IDs and completion evidence.",
    message: `1:1 TODO gate passed (${checkedCount} completed, 0 incomplete, 0 blocked)`,
  };
}


function normalizeRelPattern(raw) {
  let s = toPosixPath(String(raw ?? "").trim()).normalize("NFC");
  while (s.startsWith("./")) s = s.slice(2);
  if (s.startsWith("/")) s = s.slice(1);
  return s;
}

export function matchGlob(filePath, rawPattern) {
  const file = normalizeRelPattern(filePath);
  let pattern = normalizeRelPattern(rawPattern);
  if (!pattern) return false;
  if (pattern.endsWith("/")) pattern = `${pattern}**`;

  // Escape regex metacharacters except glob tokens (* and ?)
  let regexStr = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        // Handle "**/" matching zero or more directories
        if (pattern[i + 2] === "/") {
          regexStr += "(?:.*/)?";
          i += 2;
        } else {
          regexStr += ".*";
          i += 1;
        }
      } else {
        regexStr += "[^/]*";
      }
    } else if (ch === "?") {
      regexStr += "[^/]";
    } else if ("\\^$.|+()[]{}".includes(ch)) {
      regexStr += `\\${ch}`;
    } else {
      regexStr += ch;
    }
  }
  regexStr += "$";
  return new RegExp(regexStr).test(file);
}

function parseChangedFilesArg(values) {
  if (!values) return null;
  return [...new Set(parseCsvList(values).map(normalizeRelPattern).filter(Boolean))].sort();
}

function collectGitChangedFiles(targetDir, baseRef, headRef = null) {
  if (headRef && !baseRef) {
    return {
      available: false,
      mode: "invalid-ref",
      baseRef: null,
      headRef,
      error: "--head-ref requires --base-ref.",
      files: [],
    };
  }

  // Explicit CI commit-to-commit range: baseRef...headRef only
  if (baseRef && headRef) {
    const rangeRes = getChangedFilesAgainstBase(targetDir, baseRef, headRef);
    return {
      available: rangeRes.available,
      mode: "commit-range",
      baseRef,
      headRef,
      error: rangeRes.error || null,
      files: [...new Set(rangeRes.files.map(normalizeRelPattern).filter(Boolean))].sort(),
    };
  }

  // Local / branch mode: combine committed diff against baseRef (explicit or auto-detected) + working-tree changes
  const effectiveBase = baseRef || resolveDefaultBaseRef(targetDir);
  const worktreeRes = getWorktreeChangedFiles(targetDir);
  const committedRes = effectiveBase
    ? getChangedFilesAgainstBase(targetDir, effectiveBase, null)
    : { available: false, files: [] };

  // Fail closed whenever an explicit --base-ref (or resolved base ref) fails to diff
  if (baseRef && !committedRes.available) {
    return {
      available: false,
      mode: "base+worktree",
      baseRef,
      headRef: null,
      error: committedRes.error || `Failed to diff against explicit --base-ref '${baseRef}'.`,
      files: [],
    };
  }
  if (!baseRef && effectiveBase && !committedRes.available) {
    return {
      available: false,
      mode: "auto-base+worktree",
      baseRef: effectiveBase,
      headRef: null,
      error: committedRes.error || `Failed to diff against auto-detected base ref '${effectiveBase}'.`,
      files: [],
    };
  }
  if (!worktreeRes.available && !committedRes.available) {
    return {
      available: false,
      mode: "unavailable",
      baseRef: effectiveBase,
      headRef: null,
      error: worktreeRes.error || committedRes.error || "Could not determine changed files from git.",
      files: [],
    };
  }

  const combined = [
    ...new Set(
      [...committedRes.files, ...worktreeRes.files]
        .map(normalizeRelPattern)
        .filter(Boolean)
    ),
  ].sort();

  const mode = effectiveBase
    ? baseRef
      ? "base+worktree"
      : "auto-base+worktree"
    : "worktree-only";

  return {
    available: true,
    mode,
    baseRef: effectiveBase,
    headRef: null,
    error: null,
    files: combined,
  };
}

export function verifyDiffScope(targetDir, options = {}) {
  const { lockPath = null, baseRef = null, headRef = null, changedFiles = null } = options;
  if (!lockPath) {
    return {
      ok: false,
      command: "gate --diff-scope",
      message: "Missing required --lock <file> for diff-scope verification.",
      fix_hint: "Pass the locked requirement file via --lock .agents/.todo-lock.json.",
    };
  }

  let lock;
  try {
    lock = loadTodoLock(lockPath, targetDir);
  } catch (err) {
    return {
      ok: false,
      command: "gate --diff-scope",
      message: err.message,
      fix_hint: "Create a valid lock file using `orch-kit todo lock --from <spec> --out <lock.json>`.",
    };
  }

  const forbiddenPaths = [
    ...new Set(
      (Array.isArray(lock.forbiddenPaths) ? lock.forbiddenPaths : [])
        .map(normalizeRelPattern)
        .filter(Boolean)
    ),
  ];
  const allowedPaths = [
    ...new Set(
      [
        ...(Array.isArray(lock.allowedPaths) ? lock.allowedPaths : []),
        ...lock.items.flatMap((it) => (Array.isArray(it.scopePaths) ? it.scopePaths : [])),
      ]
        .map(normalizeRelPattern)
        .filter(Boolean)
    ),
  ];
  const nonGoals = Array.isArray(lock.nonGoals) ? lock.nonGoals : [];

  if (allowedPaths.length === 0 && forbiddenPaths.length === 0) {
    return {
      ok: false,
      command: "gate --diff-scope",
      lock_path: lock.path,
      message: "Lock file defines no scopePaths or forbiddenPaths to enforce (Fail-Closed).",
      fix_hint: "Add 'scope: <paths>' on requirements or 'Forbidden: <paths>' in your todo lock spec.",
    };
  }

  let files;
  let diffMeta = { mode: "explicit", baseRef, headRef };
  if (changedFiles !== null && changedFiles.length > 0) {
    files = parseChangedFilesArg(changedFiles);
  } else {
    const gitRes = collectGitChangedFiles(targetDir, baseRef, headRef);
    if (!gitRes.available) {
      return {
        ok: false,
        command: "gate --diff-scope",
        lock_path: lock.path,
        diff_mode: gitRes.mode,
        base_ref: gitRes.baseRef,
        head_ref: gitRes.headRef,
        message: gitRes.error || "Could not determine changed files from git.",
        fix_hint:
          baseRef || headRef
            ? "Verify that --base-ref and --head-ref resolve to valid commits in this git repository."
            : "Run inside a git repository or pass explicit files via --changed-files <file1,file2>.",
      };
    }
    files = gitRes.files;
    diffMeta = { mode: gitRes.mode, baseRef: gitRes.baseRef, headRef: gitRes.headRef };
  }

  const forbiddenViolations = [];
  const outOfScopeFiles = [];

  for (const file of files) {
    const matchedForbidden = forbiddenPaths.find((pat) => matchGlob(file, pat));
    if (matchedForbidden) {
      forbiddenViolations.push({ file, pattern: matchedForbidden });
      continue;
    }
    if (allowedPaths.length > 0) {
      const matchedAllowed = allowedPaths.some((pat) => matchGlob(file, pat));
      if (!matchedAllowed) {
        outOfScopeFiles.push(file);
      }
    }
  }

  if (forbiddenViolations.length > 0 || outOfScopeFiles.length > 0) {
    const parts = [];
    if (forbiddenViolations.length > 0) {
      parts.push(
        `forbidden path(s): ${forbiddenViolations.map((v) => v.file).join(", ")}`
      );
    }
    if (outOfScopeFiles.length > 0) {
      parts.push(`out-of-scope file(s): ${outOfScopeFiles.join(", ")}`);
    }
    return {
      ok: false,
      command: "gate --diff-scope",
      lock_path: lock.path,
      diff_mode: diffMeta.mode,
      base_ref: diffMeta.baseRef,
      head_ref: diffMeta.headRef,
      changed_files: files,
      allowed_paths: allowedPaths,
      forbidden_paths: forbiddenPaths,
      non_goals: nonGoals,
      forbidden_violations: forbiddenViolations,
      out_of_scope_files: outOfScopeFiles,
      message: `Diff-scope gate failed (${parts.join("; ")})`,
      fix_hint:
        "Revert out-of-scope or forbidden modifications, or update the locked requirement scope via DecisionGate before proceeding.",
    };
  }

  return {
    ok: true,
    command: "gate --diff-scope",
    lock_path: lock.path,
    diff_mode: diffMeta.mode,
    base_ref: diffMeta.baseRef,
    head_ref: diffMeta.headRef,
    changed_count: files.length,
    changed_files: files,
    allowed_paths: allowedPaths,
    forbidden_paths: forbiddenPaths,
    non_goals: nonGoals,
    forbidden_violations: [],
    out_of_scope_files: [],
    message: `Diff-scope gate passed (${files.length} changed file(s) within locked scope, mode: ${diffMeta.mode}, 0 forbidden violations)`,
  };
}


function escapeMdCell(value) {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

export function generatePrTable(todoPath, options = {}) {
  const {
    lockPath = null,
    expectCount = null,
    evidencePath = null,
    outPath = null,
    targetDir = process.cwd(),
    verifyEvidencePaths = true,
  } = options;

  if (!lockPath) {
    return {
      ok: false,
      command: "todo pr-table",
      message: "Missing required --lock <file> for PR reconciliation table generation.",
      fix_hint: "Pass the locked requirement file via --lock .agents/.todo-lock.json.",
    };
  }

  const todoRes = verifyTodoReport(todoPath, {
    lockPath,
    expectCount,
    targetDir,
    verifyEvidencePaths,
  });
  if (!todoRes.ok) {
    return {
      ...todoRes,
      command: "todo pr-table",
    };
  }

  let evidence = null;
  if (evidencePath) {
    const fullEv = path.resolve(targetDir, evidencePath);
    if (!fs.existsSync(fullEv)) {
      return {
        ok: false,
        command: "todo pr-table",
        message: `Evidence file not found: ${fullEv}`,
        fix_hint: "Pass an existing --evidence JSON path or omit --evidence.",
      };
    }
    try {
      evidence = JSON.parse(fs.readFileSync(fullEv, "utf8"));
    } catch (err) {
      return {
        ok: false,
        command: "todo pr-table",
        message: `Failed to parse evidence JSON (${fullEv}): ${err.message}`,
        fix_hint: "Regenerate evidence via `orch-kit check --evidence <path>`.",
      };
    }
  }

  const lines = [
    "### 1:1 Requirement Reconciliation",
    "| ID | Requirement | Status | Evidence |",
    "| :--- | :--- | :---: | :--- |",
  ];
  for (const row of todoRes.reconciliation || []) {
    lines.push(
      `| \`${escapeMdCell(row.id)}\` | ${escapeMdCell(row.summary)} | \`${escapeMdCell(row.status)}\` | ${escapeMdCell(row.evidence || "-")} |`
    );
  }

  if (evidence && evidence.checks && typeof evidence.checks === "object") {
    const commitSha = evidence.commit?.sha ? String(evidence.commit.sha).slice(0, 12) : "unknown";
    const signedLabel = evidence.signature?.algorithm ? ` (${evidence.signature.algorithm} signed)` : "";
    const checkSummary = Object.values(evidence.checks)
      .map((c) => `\`${c.id}\` (${c.status}, ${c.durationMs}ms)`)
      .join(", ");
    lines.push("");
    lines.push("### Observed Verification");
    lines.push(`- **Commit:** \`${commitSha}\`${signedLabel}`);
    lines.push(`- **Checks:** ${checkSummary || "none"}`);
    if (evidence.executionEnvironment?.isolated) {
      lines.push("- **Execution:** Isolated writable build directory");
    }
  }

  const markdown = lines.join("\n") + "\n";
  let resolvedOut = null;
  if (outPath) {
    resolvedOut = path.resolve(targetDir, outPath);
    atomicWriteFile(resolvedOut, markdown, "utf8");
  }

  return {
    ok: true,
    command: "todo pr-table",
    item_count: (todoRes.reconciliation || []).length,
    out_path: resolvedOut,
    markdown,
    message: resolvedOut
      ? `Generated 1:1 PR reconciliation table (${(todoRes.reconciliation || []).length} item(s)) at ${resolvedOut}`
      : `Generated 1:1 PR reconciliation table (${(todoRes.reconciliation || []).length} item(s))`,
  };
}
