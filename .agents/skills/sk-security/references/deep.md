# `sk-security` Deep Mode Protocol

Load this reference **only** when running at `weight: deep` (Track 2 or escalated tasks).

1. **Runtime Read-Only Review:** Run static/code inspection inside `orch-kit verify-env prepare-ro` / `run-ro` (or a host read-only mount) and never mutate the source workspace.
2. **Full Adversarial Audit Axes:**
   - Secret exposure (`.env`, hardcoded tokens, debug logs, packaged tarballs)
   - Injection surfaces (SQL, shell `execSync`, HTML/XSS, symlink/path traversal, SSRF)
   - Authorization, privilege escalation, and policy/CI tampering boundaries
   - Untrusted external input handling and supply-chain dependency risk
3. **Honest Residual Risk Reporting:** Explicitly list runtime, container, OS, or infrastructure boundaries that cannot be proven statically as residual risks.
