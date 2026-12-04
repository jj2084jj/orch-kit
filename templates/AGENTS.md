# Project Agent Entrypoint (`orch-kit`)

- **Project Config:** `project.config.json`
- **Resolved Registry:** `.agents/.resolved-registry.json`
- **Core Invariants:** `.agents/rules/orchestration-core.md`
- **Project Overrides:** `.agents/local-overrides/` (preserved across `orch-kit update`)
- **Workflow Triage & Escalation:** `.agents/skills/sk-pm/SKILL.md`

## Machine-Enforced Completion Commands
- Lock requirements before multi-item work: `npx @jj2084jj/orch-kit todo lock --from <spec> --out .agents/.todo-lock.json`
- Verify 1:1 completion & evidence: `npx @jj2084jj/orch-kit gate --todo <report> --lock .agents/.todo-lock.json`
- Run required verification checks: `npx @jj2084jj/orch-kit gate`
