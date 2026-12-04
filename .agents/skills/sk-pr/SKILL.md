---
name: sk-pr
description: >-
  Standard Git PR description skill (Model-invoked) with light/standard/deep
  output depth scaling from 5-line summaries to full 4-section Merge-Danger
  reports.
---

# Standard Git PR Skill (`sk-pr`)

## Execution Depth
- **`light`:** Concise 3–5 line summary of changes plus the exact observed verification command and result.
- **`standard` (default):** Concise summary, `[1..N]` 1:1 TODO reconciliation table, observed `orch-kit gate` result, and brief risk note.
- **`deep`:** Read `references/deep.md` and emit the full 4-section PR report.
