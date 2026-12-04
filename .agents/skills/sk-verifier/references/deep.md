# `sk-verifier` Deep Mode Protocol

Load this reference **only** when running at `weight: deep` (Track 2 or escalated tasks).

1. **OS-Enforced Read-Only Review:** Inspect source files inside `orch-kit verify-env prepare-ro` / `run-ro` (or a host read-only mount) so accidental writes are denied by the execution environment.
2. **Isolated Build & Evidence Verification:** Run `npx @jj2084jj/orch-kit gate --isolated --policy <policy> --evidence <file>` and verify commit-linked evidence via `npx @jj2084jj/orch-kit gate --verify-evidence <files> --policy <policy> --commit <sha>`.
3. **Scope Fence & Change Audit:** Run `npx @jj2084jj/orch-kit gate --diff-scope --lock <lock>` and (when reviewing an existing checkout) confirm zero unexpected source edits via `--snapshot` / `--audit-changes`.
4. **Anti-Reward-Hacking Diff Check:** Inspect the diff for deleted/disabled tests, newly added `.skip` / `.only` / `xtest`, loosened assertions, or weakened security/policy checks; return `REJECT` unless explicitly approved by the Owner.
5. **Line-by-Line Semantic Audit:** Verify every locked requirement's reported `evidence` actually satisfies its `acceptance` criteria against the real diff; return `REJECT` if any evidence is insufficient, stale, or inaccurate.
