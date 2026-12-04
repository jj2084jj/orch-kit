---
name: sk-dev
description: >-
  General-purpose implementation skill for orch-kit (Model-invoked) with
  light/standard/deep execution depth. Implements changes using resolved paths
  in .resolved-registry.json and commands in project.config.json.
---

# General Developer Skill (`sk-dev`)

## Execution Depth
- **`light`:** Apply a small, unambiguous edit directly and run the targeted check/test once. Keep diffs minimal.
- **`standard` (default):** Modify strictly within assigned `scope_paths` and `[1..N]` TODOs, align UI flows/defaults/error copy with `docs/PERSONA.md` (when present), separate presentation from domain/DB logic (DRY/facade), and verify with `npx @jj2084jj/orch-kit gate`.
- **`deep`:** Read `references/deep.md` before coding.

## Auto-Escalation
Escalate to `standard`/`deep` (or report `DecisionGate(blocked)`) if edits exceed assigned `scope_paths`, cross a high-risk boundary, or fail `orch-kit gate` twice consecutively.
