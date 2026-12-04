# Changelog

All notable changes to `@jj2084jj/orch-kit` are documented in this file.

## [1.2.0] - 2026-12-04

### Added
- **Manifest-Tracked Ownership & Safe Updates (`lib/manifest.mjs`, `lib/sync.mjs`):**
  - Tracks managed file paths and SHA-256 hashes in `.agents/.orch-kit-manifest.json`.
  - Safe pre-manifest migration: adopts files matching the package distribution while preserving modified or unknown-origin files.
  - Conflict detection (`modified-managed`, `unmanaged-collision`, `modified-removed-managed`) with `--dry-run` and `--force` support.
  - Atomic writes and transaction journal recovery (`.agents/.orch-kit-tx/journal.json`) for crash-safe updates.
  - Per-skill `.claude/skills/<skill>` linking (with per-skill copy fallback) so existing Claude Code projects keep their custom skills while receiving `sk-*` skills.
- **Required Check IDs, External Policy & Commit-Linked Evidence (`lib/gate.mjs`):**
  - Named `checks` registry in `project.config.json` (plus legacy `stack.*` check ID compatibility).
  - Out-of-branch policy enforcement via `--policy <file>` (`requiredChecks`, `pinnedCommands`, `protectedPolicyPaths`) and `--require <ids>`.
  - Commit-linked verification evidence output (`--evidence <file>`), optional HMAC-SHA256 signing (`--sign-key-env`), and multi-artifact CI merge-gate verification (`--verify-evidence <files> --commit <sha> --require-signature`).
  - One-command unified verification pipeline (`orch-kit check`) chaining `doctor -> todo -> diff-scope -> gate` with fail-fast skipping of expensive builds when preflight checks fail (`--no-fail-fast` to override).
  - Mechanical PR reconciliation table generator (`orch-kit todo pr-table --todo <report> --lock <lock> [--evidence <ev.json>]`) so `sk-pr` avoids rewriting `[1..N]` tables by hand.
  - Self-hosted 3-OS GitHub Actions CI matrix (Ubuntu/macOS/Windows × Node 18/20/22), `.orch-kit/gate-policy.json`, and `.github/CODEOWNERS`.
- **Locked 1:1 TODO Contract & Diff-Scope Fence (`lib/todo.mjs`):**
  - Pre-execution requirement & scope-fence locking (`Non-Goal:`, `Forbidden:`, `scope:`) via `orch-kit todo lock --from <spec> --out <lock.json>`.
  - Strict completion verification via `orch-kit gate --todo <report> --lock <lock.json>` checking missing IDs, unexpected IDs, duplicate IDs, blocked items, and meaningful completion evidence.
  - Mechanical diff-scope gate via `orch-kit gate --diff-scope --lock <lock.json>` rejecting out-of-scope edits and `forbiddenPaths` violations.
- **Runtime Read-Only Views & Isolated Writable Builds (`lib/workspace.mjs`):**
  - OS-enforced read-only review workspaces via `orch-kit verify-env prepare-ro | run-ro | cleanup`.
  - Isolated writable build execution via `orch-kit gate --isolated` / `--workdir <dir>` keeping source directories untouched.
  - Reframed `--snapshot` / `--audit-changes` (alias `--verify-readonly`) as an honest post-hoc change-audit tool reporting `added`, `changed`, `deleted`, and `audit_scope`.
- **3-Tier Skill Weight Profiles & Progressive Disclosure (`registry.json`, `sk-*/references/deep.md`):**
  - Added `execution_profiles` (`light`, `standard`, `deep`), `weight_escalation_triggers`, and per-skill `skill_weights` in `.agents/orchestration/registry.json`.
  - Split 7 core skills (`sk-pm`, `sk-persona`, `sk-dev`, `sk-qa`, `sk-verifier`, `sk-security`, `sk-pr`) into slim `light`/`standard` `SKILL.md` entrypoints and on-demand `references/deep.md` protocols loaded only in `deep` mode.
  - Added `sk-persona` (User-invoked) to capture target user personas, Anti-Personas, UX/copy guardrails, and user failure/churn scenarios in `docs/PERSONA.md`, wired into `sk-setup`, `sk-pm`, `sk-dev`, and `sk-qa`.
  - Added profile and `deep_reference` path checks to `scripts/validate-kit.mjs`.
- **Selective Skill Management & Diagnostics (`list`, `add`, `remove`, `doctor`, `lib/doctor.mjs`):**
  - Added shadcn-style `orch-kit list`, `orch-kit add <skills...>`, `orch-kit remove <skills...>`, and `orch-kit init --minimal | --skills <s1,s2>` backed by manifest `installedSkills` tracking so `update` only updates installed skills and never deletes unmanaged user skills.
  - Added `orch-kit doctor [--strict] [--json]` to diagnose manifest integrity, interrupted transactions, `.claude/skills` links, `project.config.json` checks, and local overrides in one command.
- **Safety & Trust-Boundary Hardening (`lib/workspace.mjs`, `lib/todo.mjs`, `lib/gate.mjs`, `.github/workflows/ci.yml`):**
  - Prevented `--workdir` and `verify-env prepare-ro --out` from ever deleting existing non-empty directories or source ancestor paths; added `.orch-kit-ro-view` marker verification to `verify-env cleanup` and `--no-symlink-node-modules` for stricter build copy isolation.
  - Fixed `--diff-scope` accuracy and consistency: switched git collection to NUL-delimited UTF-8 output (`-z`, `--no-renames`, Unicode NFC) so non-ASCII/quoted/renamed paths never bypass `forbiddenPaths`, failed closed on invalid `--base-ref`/`--head-ref`, and unified committed + worktree checks in local mode alongside explicit CI `base...head` mode.
  - Hardened CI signing boundaries: stripped signing secrets from child check environments, added standalone `gate --sign-evidence`, removed predictable fallback signing keys, and split `.github/workflows/ci.yml` into a zero-secret PR execution job (`verify`) and an isolated trusted base-branch signing/verification job (`sign-and-verify`).
  - Strengthened `gate --todo --lock` to verify referenced evidence file paths exist on disk (`--no-verify-evidence-paths` to opt out), unified `orchestration-core.md` and `registry.json` on the single `orch-kit check` contract, and made `orch-kit check` auto-detect active `.agents/.todo-lock.json` locks (`--ignore-lock` to opt out).
  - Upgraded `sk-security/references/deep.md` and `sk-qa/references/deep.md` with an external adversarial auditor protocol (read-only live bypass reproduction for non-ASCII/renamed/ancestor/invalid-ref/fake-evidence inputs, trust-boundary checks, claim-vs-code reconciliation, and severity-ranked reporting).
- **Regression Test Suite (`tests/`):**
  - 53 automated `node:test` regression tests covering install/update/recovery, selective `list`/`add`/`remove`, `doctor` & fail-fast auto-lock `check`, `todo pr-table`, nested `references/deep.md` tracking, gate policies/child-env secret stripping/`--sign-evidence`/HMAC verification, locked 1:1 TODOs + evidence path checks + NUL/Unicode/fail-closed diff-scope fences, and non-destructive `--workdir`/read-only isolation.

### Changed
- Unified all skills, rules, registry, templates, CLI output, and documentation to English.
- Deduplicated repeated Track/TODO rules across `AGENTS.md`, `orchestration-core.md`, `registry.json`, and `sk-pm/SKILL.md`.
- Narrowed `package.json` `files` allowlist to `.agents/{local-overrides,orchestration,rules,skills}` so runtime dotfiles never leak into published tarballs.
- Added version consistency enforcement across `package.json`, `.claude-plugin/plugin.json`, and `.agents/orchestration/registry.json` in `scripts/validate-kit.mjs`.

### Fixed
- Fixed P1 issue where `init` and `update` deleted user-created `.agents/skills/sk-*` skills.
- Fixed P2 issue where existing `.claude/skills/` directories were skipped during `init` and `update`.
- Fixed P1 issue where running build commands inside the same workspace tripped read-only snapshot checks.
