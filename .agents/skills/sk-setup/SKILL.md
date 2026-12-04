---
name: sk-setup
description: >-
  One-time project initialization skill for orch-kit (User-invoked). Detects
  stacks and build/test commands to configure project.config.json and generate
  .resolved-registry.json.
---

# Project Initial Setup (`sk-setup`)

1. Inspect `Cargo.toml`, `package.json`, `pyproject.toml`, and `go.mod` to configure `stack.*.dir`, named `checks`, and `gate.requiredChecks` in `project.config.json`.
2. Keep `screenshotTool` and `design.provider` set to `null` by default, enabling them only when explicitly requested by the Owner.
3. After saving the configuration, run `npx @jj2084jj/orch-kit update` to generate `.agents/.resolved-registry.json`, and run `npx @jj2084jj/orch-kit doctor` to verify the project setup is healthy.
