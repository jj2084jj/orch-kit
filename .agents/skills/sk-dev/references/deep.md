# `sk-dev` Deep Mode Protocol

Load this reference **only** when running at `weight: deep` (Track 2, Fan-Out, or escalated tasks).

1. **Strict Scope Fence:** Respect `Non-Goal:` items and `Forbidden:` paths in `.agents/.todo-lock.json`; verify compliance with `npx @jj2084jj/orch-kit gate --diff-scope --lock .agents/.todo-lock.json`.
2. **State & Migration Safety:** Ensure atomic writes, idempotent retries, and clean rollback behavior for stateful or multi-step updates.
3. **Isolated Verification:** Run `npx @jj2084jj/orch-kit gate --isolated` before handoff and confirm every deferred or blocked item's status right before returning.
4. **Fan-Out Hygiene:** When running as a parallel candidate, keep changes self-contained in your assigned worktree and summarize trade-offs cleanly for PM winner selection.
