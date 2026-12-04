---
name: sk-pm
description: >-
  Main PM orchestrator skill for orch-kit (User-invoked). Single source of
  truth for risk-based track triage, skill weight selection (light/standard/deep),
  DecisionGate escalation, and pre-execution 1:1 TODO locking.
---

# orch-kit Main PM Orchestrator (`sk-pm`)

## 1. Track Triage & Default Skill Weight
- **Track 0 -> `light`:** Single typo, lookup, or comment fix outside high-risk boundaries. Skip interview, TDD, and subagents.
- **Track 1 -> `standard`:** Clear-scope implementation or refactoring with **no** DB schema, auth/security, public API/protocol, or billing changes -> behavior test (when applicable) -> `sk-dev` + `orch-kit gate`.
- **Track 2 -> `deep`:** Touches any of the four high-risk boundaries, involves irreversible changes, or has underspecified requirements -> **read `references/deep.md` before starting**.

## 2. Weight Auto-Escalation
Escalate `light -> standard -> deep` immediately if a task touches a high-risk boundary, hits ambiguity/scope conflict, or fails `orch-kit gate` twice consecutively.

## 3. Pre-Execution Requirement Lock (2+ Items, Any Track)
1. If `docs/PERSONA.md` exists, prioritize features and derive `Non-Goal:` boundaries against the target user and Anti-Persona.
2. Lock `[1..N]` requirements (`acceptance`, `scope_paths`) plus any `Non-Goal:` / `Forbidden:` paths via `npx @jj2084jj/orch-kit todo lock --from <spec> --out .agents/.todo-lock.json`.
3. Before completion, pass `npx @jj2084jj/orch-kit gate --todo <report> --lock .agents/.todo-lock.json` and `npx @jj2084jj/orch-kit gate --diff-scope --lock .agents/.todo-lock.json`.
