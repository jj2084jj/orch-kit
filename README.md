<div align="center">
<img width="150" height="150" alt="전기 고양이 귀 회로 로고" src="https://github.com/user-attachments/assets/b6b53d60-c759-44c7-9f20-98302f6848a2" />
<h1>orch-kit</h1>

<p>
  <a href="#how-it-works">how it works</a> ·
  <a href="#skills--execution-weights">skills</a> ·
  <a href="#architecture--trust-boundaries">architecture</a> ·
  <a href="#quick-start">quick start</a> ·
  <a href="#external-packs">external packs</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Version-v1.2.0-0A2540?style=flat-square" alt="Version" />
  <img src="https://img.shields.io/badge/Namespace-sk--*-635BFF?style=flat-square" alt="Namespace" />
  <img src="https://img.shields.io/badge/Gate-CLI%20Hard%20Gate%20%2B%20HMAC--SHA256-007362?style=flat-square" alt="Hard Gate" />
  <img src="https://img.shields.io/badge/Dependencies-0-1F2937?style=flat-square" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/License-MIT-DF1B41?style=flat-square" alt="MIT" />
</p>

<p><strong>Project-agnostic multi-agent workflow skills + machine-enforced completion verification CLI</strong></p>

</div>

`orch-kit` splits agent governance along a clear boundary: **skills provide context-dependent judgment**, while the **zero-dependency CLI enforces file ownership, requirement coverage, scope fences, read-only review views, isolated builds, and signed CI merge gates**.

---

## how it works

<p align="center">
  <img src="./docs/images/workflow-pipeline.jpg" alt="orch-kit End-to-End Agent Workflow and Verification Pipeline" width="100%" />
</p>

1. **Safe Setup (`init` / `add` / `remove` / `doctor`):** Installs either the full kit, a minimal starter pack (`--minimal`), or individual cherry-picked skills (`shadcn`-style) while recording every managed file's SHA-256 hash in `.agents/.orch-kit-manifest.json`. Custom user `sk-*` skills, existing `.claude/skills/*` entries, and `.agents/local-overrides/` are always preserved, and interrupted updates recover cleanly via `.agents/.orch-kit-tx/`.
2. **Triage & Requirement Lock (`sk-pm` + `todo lock`):** `sk-pm` classifies work into **Track 0 (`light`)**, **Track 1 (`standard`)**, or **Track 2 (`deep`)**. Multi-item work locks `[1..N]` requirement IDs, `acceptance` criteria, `scope_paths`, `Non-Goal:` items, and `Forbidden:` paths into `.agents/.todo-lock.json` before coding starts.
3. **Behavior-First Build & Test (`sk-qa` -> `sk-dev`):** `sk-qa` turns locked acceptance criteria into failing contract tests (Red) plus rollback rehearsals for stateful changes; `sk-dev` implements cleanly within `scope_paths` until tests turn Green.
4. **Isolated Verification (`verify-env` + `gate --isolated` + `gate --diff-scope`):** Read-only agents (`sk-verifier`, `sk-security`) review source in a separate read-only copy (`chmod 0444/0555` on non-root Linux/macOS; see [Security & Isolation Boundaries](#security--isolation-boundaries) for Windows/root limits), while builds and tests execute in a separate writable copy (skipping heavy caches like `target/`, `.next/`, `.venv/`). Meanwhile, `gate --todo --lock` and `gate --diff-scope --lock` mechanically catch omitted IDs, blocked items, missing evidence, and out-of-scope edits across both committed and uncommitted changes.
5. **Signed Merge Gate (`--evidence` + `--verify-evidence`):** Required check IDs and optional `pinnedCommands` are enforced from an out-of-branch `--policy` file, emitting commit-linked evidence JSON optionally signed with **HMAC-SHA256** (`--sign-key-env`) for CI merge gates (`--verify-evidence --commit <sha> --require-signature`) run by a trusted/pinned verifier.

---

## skills & execution weights

<p align="center">
  <img src="./docs/images/skill-weights.jpg" alt="orch-kit 11 Skills and 3-Tier Execution Weights" width="100%" />
</p>

All 11 built-in skills use the `sk-*` prefix so they coexist cleanly with external packs (`anthropics/skills`, `mattpocock/skills`). Instead of duplicating skills per complexity level, core skills scale across **3 execution weights (`light` / `standard` / `deep`)** using progressive disclosure:
- **`light` (Track 0):** Loads only the slim `SKILL.md` (~600B–1.5KB), uses a fast model tier, and skips interviews/subagents.
- **`standard` (Track 1):** Loads `SKILL.md`, runs behavior tests and standard CLI gates.
- **`deep` (Track 2):** Loads `references/deep.md` on demand for deep interviews (`/grill-me`), 3-minute pre-mortems, isolated Fan-Out, OS read-only audits, and full 4-section Merge-Danger PRs.
- **Single-Owner Escalation:** `sk-pm` is the sole owner of execution weight (`light` / `standard` / `deep`). Workers fix reproducible test failures locally without self-escalating and report newly discovered high-risk impact (DB schema, auth/security, public API, billing) back to `sk-pm` for weight re-evaluation.

| Category | Skill | Default Weight | On-Demand Deep Guide | Role |
| :--- | :--- | :---: | :---: | :--- |
| **User-invoked** | `sk-pm` | `standard` | `references/deep.md` | Risk-based track triage, skill weight routing, deep interview, DecisionGate, Fan-Out |
| **User-invoked** | `sk-setup` | `standard` |  -  | Stack detection, mandatory 1-round onboarding interview (3-OS CI, policy, signing, user & agent persona), `project.config.json` & `doctor` setup |
| **User-invoked** | `sk-persona` | `standard` | `references/deep.md` | Target user persona, Anti-Persona, UX/copy guardrails & churn scenarios in `docs/PERSONA.md` |
| **User-invoked** | `sk-arch` | `deep` |  -  | Shallow module & duplicated boundary detection for Deep Module refactoring |
| **User-invoked** | `sk-retro` | `standard` |  -  | Post-session workflow retrospective and environment improvement proposals |
| **Model-invoked** | `sk-dev` | `standard` | `references/deep.md` | DRY/facade implementation within locked `scope_paths` and `Forbidden:` boundaries |
| **Model-invoked** | `sk-qa` | `standard` | `references/deep.md` | Behavior-first Red-Green-Refactor TDD, boundary matrix, and rollback rehearsals |
| **Model-invoked** | `sk-verifier` | `standard` | `references/deep.md` | Read-only gate verification, isolated builds, and semantic evidence review |
| **Model-invoked** | `sk-security` | `standard` | `references/deep.md` | Read-only secret/injection/trust-boundary adversarial security audit |
| **Model-invoked** | `sk-reflector` | `light` |  -  | Post-milestone read-only Candidate JSON reflection (0 idle LLM calls, no auto-promotion) |
| **Model-invoked** | `sk-pr` | `standard` | `references/deep.md` | Scales from 5-line summaries (`light`) to full 4-section Merge-Danger PRs (`deep`) |

---

## architecture & trust boundaries

<p align="center">
  <img src="./docs/images/isolation-boundaries.jpg" alt="orch-kit Ownership, Read-Only Enforcement, and Isolated Build Boundaries" width="100%" />
</p>

```text
orch-kit/
├── .claude-plugin/                  # Claude Code plugin & marketplace manifests
├── .github/
│   ├── CODEOWNERS                   # Protects gate policies, project config, and CI workflows
│   └── workflows/ci.yml             # 3-OS (Ubuntu/macOS/Windows) × Node 18/20/22 CI with HMAC-signed evidence
├── .orch-kit/gate-policy.json       # Self-hosted required check policy & pinnedCommands
├── .agents/
│   ├── orchestration/registry.json  # Roles, execution_profiles (light/standard/deep), skill_weights, CLI contract
│   ├── rules/orchestration-core.md  # Minimal cross-agent invariants
│   ├── local-overrides/             # Project-specific overrides (always preserved on update)
│   └── skills/                      # 5 User-invoked + 6 Model-invoked skills (sk-*) + references/deep.md
├── bin/cli.mjs                      # Thin CLI facade (init/list/add/remove/update/doctor/check/todo/verify-env/gate/validate)
├── lib/
│   ├── manifest.mjs                 # SHA-256 manifest I/O, atomic writes, path-boundary checks, shared helpers
│   ├── sync.mjs                     # Legacy migration, conflict detection, crash-safe tx journal, per-skill .claude/skills sync
│   ├── gate.mjs                     # Policy enforcement, pinnedCommands, commit evidence, HMAC-SHA256 signing & verification
│   ├── todo.mjs                     # Requirement/scope-fence lock, 1:1 TODO reconciliation, glob-based --diff-scope gate
│   ├── workspace.mjs                # OS read-only views (verify-env), heavy-cache-skipping isolated builds, change-audit snapshots
│   └── doctor.mjs                   # Skill catalog (`list`) and one-command setup diagnostics (`doctor`)
├── templates/                       # project.config.json, AGENTS.md, CLAUDE.md
├── scripts/validate-kit.mjs         # Strict agentskills.io, plugin schema, version, and profile validator
├── docs/images/                     # Architecture & skill diagrams
└── tests/                           # 53 zero-dependency regression tests (`npm test`)
```

### security & isolation boundaries

`orch-kit` is transparent about what the CLI enforces versus what requires host/CI enforcement:

| Mechanism | What the CLI enforces | Boundary & Required Host Control |
| :--- | :--- | :--- |
| **Isolated Build Copy (`gate --isolated` / `--workdir`)** | Copies source (skipping heavy caches `target/`, `.next/`, `.venv/`, etc.) into a fresh temp dir or verified empty `--workdir`. Never deletes non-empty user directories or source ancestors. | By default symlinks `node_modules` for speed (pass `--no-symlink-node-modules` to avoid linking back to source). This isolates build artifacts, not malicious processes - use containers for untrusted code. |
| **Read-Only Review Copy (`verify-env prepare-ro` / `run-ro`)** | Copies source without `node_modules` links, marks with `.orch-kit-ro-view`, and applies POSIX `chmod 0444/0555`. `verify-env cleanup` refuses directories without that marker. | Best-effort POSIX write protection for non-root Linux/macOS users. Does **not** block UID 0 (root), Windows directory writes, or network access. Use container `:ro` bind mounts or OS sandboxes for hard enforcement. |
| **Signed Merge Evidence (`--sign-evidence` + `--verify-evidence --require-signature`)** | Strips signing secrets from child check environments, supports post-execution signing (`--sign-evidence`), verifies commit SHA, required check IDs, `pinnedCommands`, and constant-time HMAC-SHA256 signatures. Never fabricates a fallback key when the env var is absent. | In `.github/workflows/ci.yml`, untrusted PR execution (`verify` job, zero secrets) is separated from evidence verification & signing (`sign-and-verify` job, trusted base-branch VM only). Note that `pinnedCommands` fixes command strings (e.g., `npm test`) while scripts live in the checked-out repo; full merge protection still requires GitHub branch Rulesets, Code Owners, and protecting `ORCH_KIT_SIGNING_KEY`. |
| **Change Scope (`gate --diff-scope`)** | Reads NUL-delimited UTF-8 git output (`-z`, `--no-renames`, Unicode NFC) so non-ASCII/quoted/renamed paths never bypass `forbiddenPaths`. Explicit CI mode (`--base-ref` + `--head-ref`) checks `base...head`; local mode unions committed + working-tree changes; invalid refs fail closed. | Requires a git repository unless explicit `--changed-files` are provided. |
| **1:1 TODO Gate (`gate --todo --lock`)** | Enforces 1:1 locked requirement IDs, blocks missing/duplicate/blocked items and placeholder evidence, and verifies that concrete file paths cited in `evidence:` exist on disk (`--no-verify-evidence-paths` to opt out). `orch-kit check` auto-detects `.agents/.todo-lock.json` unless `--ignore-lock`. | Semantic verification that tests actually satisfy acceptance criteria remains `sk-verifier`'s review responsibility. |

---

## quick start

```bash
# 1. Install all skills, a minimal starter pack, or cherry-pick skills (shadcn-style)
npx @jj2084jj/orch-kit init
npx @jj2084jj/orch-kit init --minimal
npx @jj2084jj/orch-kit list
npx @jj2084jj/orch-kit add sk-pm sk-dev sk-verifier
npx @jj2084jj/orch-kit remove sk-arch

# 2. Diagnose setup health or preview/apply updates safely
npx @jj2084jj/orch-kit doctor
npx @jj2084jj/orch-kit update --dry-run
npx @jj2084jj/orch-kit update

# 3. Lock requirements + scope fence, run single-pass unified check (fails fast before build on preflight errors), and generate PR table
npx @jj2084jj/orch-kit todo lock --from todo-spec.md --out .agents/.todo-lock.json
ORCH_KIT_SIGNING_KEY="$SIGNING_KEY" npx @jj2084jj/orch-kit check \
  --isolated \
  --policy .orch-kit/gate-policy.json \
  --lock .agents/.todo-lock.json \
  --todo todo-report.md \
  --diff-scope \
  --evidence .agents/.gate-evidence.json \
  --sign-key-env ORCH_KIT_SIGNING_KEY
npx @jj2084jj/orch-kit todo pr-table --todo todo-report.md --lock .agents/.todo-lock.json --evidence .agents/.gate-evidence.json

# 4. Run read-only review checks in an OS-enforced read-only workspace view
npx @jj2084jj/orch-kit verify-env run-ro . --cmd "ls -la"

# 5. Sign verified evidence in a separate trusted step/job and verify in CI merge gate
ORCH_KIT_SIGNING_KEY="$SIGNING_KEY" npx @jj2084jj/orch-kit gate \
  --sign-evidence .agents/.gate-evidence.json \
  --policy .orch-kit/gate-policy.json \
  --commit "$GITHUB_SHA" \
  --sign-key-env ORCH_KIT_SIGNING_KEY
ORCH_KIT_SIGNING_KEY="$SIGNING_KEY" npx @jj2084jj/orch-kit gate \
  --verify-evidence .agents/.gate-evidence.json \
  --policy .orch-kit/gate-policy.json \
  --commit "$GITHUB_SHA" \
  --require-signature
```

---

## external packs

```bash
# Anthropic official skills (Apache 2.0)
/plugin marketplace add anthropics/skills
/plugin install document-skills@anthropic-agent-skills

# Matt Pocock engineering skills (MIT)
npx skills@latest add mattpocock/skills
```
