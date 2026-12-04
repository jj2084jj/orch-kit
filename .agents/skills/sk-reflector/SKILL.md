---
name: sk-reflector
description: >-
  작업 종료 시 1회 실행되어 반복 오류와 개선안을 Candidate JSON으로만 추출하는
  읽기 전용 성찰 스킬(Model-invoked, Idle 0회, 자동 승격 금지).
---

# Candidate-Only 성찰 스킬 (`sk-reflector`)

- **읽기 전용 & 자동 승격 금지:** 코드·문서·스킬을 직접 덮어쓰지 않고 `.agents/local-overrides/` 반영 후보만 JSON으로 제안한다.
- **Idle LLM 호출 0회:** 백그라운드 주기 실행 금지, 마일스톤 종료 시 1회만 실행.
- **승격 게이트:** Holdout 통과 + Owner 명시 승인 후에만 반영한다.
