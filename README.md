<img width="1254" height="1254" alt="전기 고양이 귀 회로 로고" src="https://github.com/user-attachments/assets/b6b53d60-c759-44c7-9f20-98302f6848a2" /><div align="center">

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
4. **Isolated Verification (`verify-env` + `gate --isolated` + `gate --diff-scope`):** Read-only agents (`sk-verifier`, `sk-security`) review source inside an OS-enforced read-only copy (`chmod 0444/0555`), while builds and tests execute in a separate writable directory (skipping heavy caches like `target/`, `.next/`, `.venv/`). Meanwhile, `gate --todo --lock` and `gate --diff-scope --lock` mechanically catch omitted IDs, blocked items, missing evidence, and forbidden file edits.
5. **Signed Merge Gate (`--evidence` + `--verify-evidence`):** Required check IDs and optional `pinnedCommands` are enforced from an out-of-branch `--policy` file, emitting commit-linked evidence JSON optionally signed with **HMAC-SHA256** (`--sign-key-env`) for CI merge gates (`--verify-evidence --commit <sha> --require-signature`).

---

## skills & execution weights

<p align="center">
  <img src="./docs/images/skill-weights.jpg" alt="orch-kit 11 Skills and 3-Tier Execution Weights" width="100%" />
</p>

All 11 built-in skills use the `sk-*` prefix so they coexist cleanly with external packs (`anthropics/skills`, `mattpocock/skills`). Instead of duplicating skills per complexity level, core skills scale across **3 execution weights (`light` / `standard` / `deep`)** using progressive disclosure:
- **`light` (Track 0):** Loads only the slim `SKILL.md` (~600B–1.5KB), uses a fast model tier, and skips interviews/subagents.
- **`standard` (Track 1):** Loads `SKILL.md`, runs behavior tests and standard CLI gates.
- **`deep` (Track 2):** Loads `references/deep.md` on demand for deep interviews (`/grill-me`), 3-minute pre-mortems, isolated Fan-Out, OS read-only audits, and full 4-section Merge-Danger PRs.
- **Auto-Escalation:** Automatically escalates `light -> standard -> deep` whenever changes touch high-risk boundaries (DB schema, auth/security, public API, billing), hit ambiguity, or fail `orch-kit gate` twice consecutively.

| Category | Skill | Default Weight | On-Demand Deep Guide | Role |
| :--- | :--- | :---: | :---: | :--- |
| **User-invoked** | `sk-pm` | `standard` | `references/deep.md` | Risk-based track triage, skill weight routing, deep interview, DecisionGate, Fan-Out |
| **User-invoked** | `sk-setup` | `standard` | — | Stack detection, mandatory 1-round onboarding interview (3-OS CI, policy, signing, user & agent persona), `project.config.json` & `doctor` setup |
| **User-invoked** | `sk-persona` | `standard` | `references/deep.md` | Target user persona, Anti-Persona, UX/copy guardrails & churn scenarios in `docs/PERSONA.md` |
| **User-invoked** | `sk-arch` | `deep` | — | Shallow module & duplicated boundary detection for Deep Module refactoring |
| **User-invoked** | `sk-retro` | `standard` | — | Post-session workflow retrospective and environment improvement proposals |
| **Model-invoked** | `sk-dev` | `standard` | `references/deep.md` | DRY/facade implementation within locked `scope_paths` and `Forbidden:` boundaries |
| **Model-invoked** | `sk-qa` | `standard` | `references/deep.md` | Behavior-first Red-Green-Refactor TDD, boundary matrix, and rollback rehearsals |
| **Model-invoked** | `sk-verifier` | `standard` | `references/deep.md` | Read-only gate verification, isolated builds, and semantic evidence review |
| **Model-invoked** | `sk-security` | `standard` | `references/deep.md` | Read-only secret/injection/trust-boundary adversarial security audit |
| **Model-invoked** | `sk-reflector` | `light` | — | Post-milestone read-only Candidate JSON reflection (0 idle LLM calls, no auto-promotion) |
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
└── tests/                           # 44 zero-dependency regression tests (`npm test`)
```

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

# 3. Lock requirements + scope fence before multi-item work & verify 1:1 completion + diff scope
npx @jj2084jj/orch-kit todo lock --from todo-spec.md --out .agents/.todo-lock.json
npx @jj2084jj/orch-kit gate --todo todo-report.md --lock .agents/.todo-lock.json
npx @jj2084jj/orch-kit gate --diff-scope --lock .agents/.todo-lock.json

# 4. One-command unified verification (doctor -> todo -> diff-scope -> isolated gate with HMAC-signed evidence)
ORCH_KIT_SIGNING_KEY="$SIGNING_KEY" npx @jj2084jj/orch-kit check \
  --isolated \
  --policy .orch-kit/gate-policy.json \
  --lock .agents/.todo-lock.json \
  --todo todo-report.md \
  --diff-scope \
  --evidence .agents/.gate-evidence.json \
  --sign-key-env ORCH_KIT_SIGNING_KEY

# 5. Run read-only review checks in an OS-enforced read-only workspace view
npx @jj2084jj/orch-kit verify-env run-ro . --cmd "ls -la"

# 6. Verify signed evidence in CI merge gate (supports multiple parallel job artifacts)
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
