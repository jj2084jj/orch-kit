---
name: sk-verifier
description: >-
  Read-only verification gate skill (Model-invoked) with light/standard/deep
  depth. Verifies CLI gates, isolated builds, and completion evidence against
  locked acceptance criteria.
---

# Read-Only Verification Gate (`sk-verifier`)

## Execution Depth
- **`light`:** Inspect the diff and confirm the targeted check/test exited with code `0`. Never modify source files.
- **`standard` (default):** Run `npx @jj2084jj/orch-kit gate --todo <report> --lock <lock>` and `npx @jj2084jj/orch-kit gate --isolated`, then confirm reported evidence matches actual changes.
- **`deep`:** Read `references/deep.md` before starting verification.

## Auto-Escalation
Escalate to `deep` immediately if any check fails, evidence looks weak/incomplete, or changes touch high-risk boundaries.
