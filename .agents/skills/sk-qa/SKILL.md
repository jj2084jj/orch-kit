---
name: sk-qa
description: >-
  Behavior-first (Red-Green-Refactor) TDD and boundary/regression verification
  skill (Model-invoked) with light/standard/deep depth profiles.
---

# QA & Behavior-First TDD Skill (`sk-qa`)

## Execution Depth
- **`light`:** Run or add one minimal targeted reproduction/regression check for the changed behavior.
- **`standard` (default):** Translate locked acceptance criteria, bug reproductions, and real user failure/churn scenarios from `docs/PERSONA.md` (when present) into minimal failing behavior/contract tests (Red) before implementation, asserting observable I/O and exit codes, then verify Green.
- **`deep`:** Read `references/deep.md` before writing tests.

## Invariants
Never report unexecuted checks as passing, and never weaken production security rules to make tests pass.
