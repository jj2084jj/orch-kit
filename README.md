<div align="center">

<h1>orch-kit</h1>

<p>
  <a href="#quick-start">quick start</a> ·
  <a href="#architecture">architecture</a> ·
  <a href="#skills">skills</a> ·
  <a href="#external-packs">external packs</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Version-v1.2.0-0A2540?style=flat-square" alt="Version" />
  <img src="https://img.shields.io/badge/Namespace-sk--*-635BFF?style=flat-square" alt="Namespace" />
  <img src="https://img.shields.io/badge/Gate-CLI%20Hard%20Gate%20%2B%20SHA--256-007362?style=flat-square" alt="Hard Gate" />
  <img src="https://img.shields.io/badge/License-MIT-DF1B41?style=flat-square" alt="MIT" />
</p>

<p><strong>Project-agnostic multi-agent workflow skills and completion verification CLI</strong></p>

</div>

**All-Track 1:1 TODO Anti-Omission Gate**
Whenever two or more requirements are requested (Track 0/1/2), lock a `[1..N]` checklist before starting and reconcile every item 1:1 against the original request before completion. [rules →](./.agents/rules/orchestration-core.md)

**CLI Hard Gate, Isolated Builds & Read-Only Review Views**
Don't rely on prompt promises alone. `orch-kit gate --isolated` runs required build and test checks in a separate writable directory (emitting commit-linked evidence JSON), `orch-kit verify-env` enforces OS-level read-only permissions for review passes, and `--snapshot` / `--audit-changes` audits workspace changes post-hoc. [cli →](./bin/cli.mjs)

**Manifest-Tracked Safe Install & Update**
`init` and `update` track every managed file's path and SHA-256 hash in `.agents/.orch-kit-manifest.json`. Custom user `sk-*` skills, existing `.claude/skills/*` entries, and `.agents/local-overrides/` are preserved, modified managed files are reported as conflicts instead of silently overwritten, and interrupted updates recover cleanly via `.agents/.orch-kit-tx/`. [sync →](./lib/sync.mjs)

**`sk-*` Namespace Isolation**
All built-in skills (`sk-pm`, `sk-dev`, `sk-verifier`, `sk-retro`, etc.) use the `sk-` prefix so they coexist without collisions alongside `mattpocock/skills` and `anthropics/skills`.

**Risk-Based Track Triage & 3-Tier Skill Weights (`light` / `standard` / `deep`)**
Distinguishes Track 0/1/2 by high-risk boundaries rather than file count, and scales each skill's execution depth (`light` -> `standard` -> `deep`) with on-demand `references/deep.md` progressive disclosure so lightweight tasks don't burn heavy reasoning tokens.

## quick start

~~~bash
# 1. Install all skills, a minimal subset, or cherry-pick skills (shadcn-style)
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
ORCH_KIT_SIGNING_KEY="$SIGNING_KEY" npx @jj2084jj/orch-kit check --isolated --policy .orch-kit/gate-policy.json --lock .agents/.todo-lock.json --todo todo-report.md --diff-scope --evidence .agents/.gate-evidence.json --sign-key-env ORCH_KIT_SIGNING_KEY

# 5. Run read-only review checks in an OS-enforced read-only workspace view
npx @jj2084jj/orch-kit verify-env run-ro . --cmd "ls -la"

# 6. Verify signed evidence in CI merge gate (supports multiple parallel job artifacts)
ORCH_KIT_SIGNING_KEY="$SIGNING_KEY" npx @jj2084jj/orch-kit gate --verify-evidence .agents/.gate-evidence.json --policy .orch-kit/gate-policy.json --commit "$GITHUB_SHA" --require-signature
~~~

## external packs

~~~bash
# Anthropic official skills (Apache 2.0)
/plugin marketplace add anthropics/skills
/plugin install document-skills@anthropic-agent-skills

# Matt Pocock engineering skills (MIT)
npx skills@latest add mattpocock/skills
~~~

## architecture

~~~text
orch-kit/
├── .claude-plugin/                  # Claude Code plugin & marketplace manifests
├── .agents/
│   ├── orchestration/registry.json  # Roles, skill weight profiles, and CLI gate contract
│   ├── rules/orchestration-core.md  # Minimal cross-agent invariants
│   ├── local-overrides/             # Project-specific overrides (always preserved on update)
│   └── skills/                      # 4 User-invoked + 6 Model-invoked skills (sk-*) + references/deep.md
├── bin/cli.mjs                      # init / list / add / remove / update / doctor / check / todo / verify-env / gate / validate
├── lib/                             # manifest, sync, gate, todo, workspace, doctor modules
├── templates/                       # project.config.json, AGENTS.md, CLAUDE.md
├── scripts/                         # validate-kit.mjs
└── tests/                           # Regression test suite (npm test)
~~~

## skills

| Category | Skill | Role |
| :--- | :--- | :--- |
| **User-invoked** | `sk-pm` | Risk-based track triage, 1:1 TODO mapping, DecisionGate, Fan-Out coordination |
| **User-invoked** | `sk-setup` | Stack & command auto-detection and `project.config.json` initialization |
| **User-invoked** | `sk-arch` | Shallow module & duplicated boundary detection for Deep Module refactoring |
| **User-invoked** | `sk-retro` | Post-session workflow retrospective and environment improvement proposals |
| **Model-invoked** | `sk-dev`, `sk-qa`, `sk-verifier`, `sk-security`, `sk-reflector`, `sk-pr` | Implementation, TDD, read-only verification/security/reflection, and PR reporting |
