---
trigger: always_on
---

# orch-kit Core Invariants

1. **Configuration Precedence:** Operate from `project.config.json` and `.agents/.resolved-registry.json`. Merge `.agents/local-overrides/` with highest priority.
2. **CLI-Enforced Completion:** Do not rely on prose claims alone. Multi-item work must lock requirement IDs and acceptance criteria via `orch-kit todo lock` and pass `sk-verifier`'s single `orch-kit check --isolated --lock <lock> --todo <report> --diff-scope` pass before completion (use standalone `orch-kit gate` subcommands only for CI or targeted sub-steps).
3. **Context Judgment Owner:** Track triage, DecisionGate escalation, and Fan-Out coordination rules are defined solely in `sk-pm`.
4. **Namespace & Safe Updates:** Built-in skills use the `sk-*` prefix to avoid collisions with external skill packs. Place all project customizations inside `.agents/local-overrides/` so `orch-kit update` preserves them cleanly.
