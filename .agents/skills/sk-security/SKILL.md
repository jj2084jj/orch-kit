---
name: sk-security
description: >-
  Read-only adversarial security audit skill (Model-invoked) with
  light/standard/deep depth. Audits secrets, injection, privilege escalation,
  and trust boundaries inside a read-only view.
---

# Adversarial Security Audit Skill (`sk-security`)

## Execution Depth
- **`light`:** Fast diff-only scan for exposed secrets (`.env`, API keys, tokens) and obvious command/SQL/HTML/path injection.
- **`standard` (default):** Review changed files for input validation, least-privilege checks, path traversal, and unsafe dependency additions.
- **`deep`:** Read `references/deep.md` before starting the audit.

## Auto-Escalation
Escalate to `deep` immediately if changes touch authentication, authorization, cryptography, policy files, CI workflows, or untrusted input parsers.
