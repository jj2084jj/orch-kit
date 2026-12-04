---
name: sk-setup
description: >-
  One-time project initialization skill for orch-kit (User-invoked). Auto-detects
  stacks and runs a mandatory one-round onboarding interview (CI OS matrix,
  required gate policy, evidence signing, skill footprint, agent persona) before
  configuring project.config.json, local-overrides, and CI files.
---

# Project Initial Setup (`sk-setup`)

## 1. Auto-Detect First (Read-Only)
Inspect `Cargo.toml`, `package.json`, `pyproject.toml`, `go.mod`, existing `.github/workflows/`, and `.claude/skills/` to draft candidate `stack.*.dir`, named `checks`, and `gate.requiredChecks`.

## 2. Mandatory One-Round Onboarding Interview
Before writing `project.config.json`, overrides, or CI files, ask the Owner **once** (in a single concise round) to confirm:
1. **CI OS & Runtime Matrix:**
   - `Linux only (ubuntu-latest)` (recommended for web/backend services)
   - `3-OS cross-platform (ubuntu-latest, macos-latest, windows-latest)` (recommended for CLIs, libraries, desktop apps)
   - `No CI workflow generation (local checks only)`
   - Target runtime version matrix (e.g., Node `18/20/22`).
2. **Required Merge-Gate Checks & Policy Protection:**
   - Confirm the detected required check IDs (e.g., `web:typecheck`, `web:test`, `rules:test`).
   - Confirm whether to scaffold `.orch-kit/gate-policy.json` (with `pinnedCommands` and `protectedPolicyPaths`) and `.github/CODEOWNERS`.
3. **Isolated Builds & Evidence Signing:**
   - `Isolated build (--isolated) + HMAC-SHA256 signed evidence (--sign-key-env ORCH_KIT_SIGNING_KEY)` (recommended for team CI)
   - `Standard gate (unsigned)`.
4. **Skill Footprint & External Tooling:**
   - Skill selection (`--minimal`, full 10 skills, or custom `orch-kit add <skills...>`).
   - Keep `screenshotTool` and `design.provider` set to `null` unless the Owner explicitly opts in.
5. **Agent Persona & Communication Style:**
   - **Persona / Stance:** e.g., `Pragmatic Staff Engineer` (concise, candid trade-offs), `Strict Security/Correctness Reviewer`, `Collaborative Pair Programmer`, or a custom persona.
   - **Language Policy:** preferred chat language vs. code/docs/commit language.
   - **Autonomy Boundary:** actions allowed autonomously vs. actions requiring explicit Owner confirmation.

## 3. Apply & Verify
1. Save `project.config.json` (`stack.*.dir`, `checks`, `gate.requiredChecks`).
2. Save the chosen agent persona to `.agents/local-overrides/persona.md` so it applies with highest priority and is preserved across `orch-kit update`.
3. Scaffold `.orch-kit/gate-policy.json`, `.github/workflows/ci.yml`, and `.github/CODEOWNERS` according to the Owner's answers without overwriting existing unrelated CI workflows.
4. Run `npx @jj2084jj/orch-kit update` to generate `.agents/.resolved-registry.json`.
5. Run `npx @jj2084jj/orch-kit doctor` to verify the project setup is healthy.
