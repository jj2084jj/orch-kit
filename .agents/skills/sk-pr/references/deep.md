# `sk-pr` Deep Mode Protocol

Load this reference **only** when running at `weight: deep` (Track 2 or high-risk PRs).

Emit all four mandatory sections:
1. **Changes:** Concise summary + `[1..N]` 1:1 TODO reconciliation table + observed `orch-kit gate` & `--verify-evidence` / `--diff-scope` results.
2. **Screenshots (AS-IS -> TO-BE / TODO):** Before/after visual comparison when `project.config.json#orchestration.screenshotTool` is configured (mark `N/A` with reason when `null` or non-UI work).
3. **Issues & Risks (Merge-Danger):** `Two-Way Door` vs `One-Way Door` classification, blast radius, DecisionGate log, policy changes, and residual risks.
4. **Trade-offs & Considerations:** Design trade-offs, Fan-Out alternative comparisons, ADR Lite links, and `sk-reflector` candidates.
