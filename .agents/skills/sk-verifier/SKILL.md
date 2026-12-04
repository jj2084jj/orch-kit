---
name: sk-verifier
description: >-
  엄격한 읽기 전용 검증 게이트 스킬(Model-invoked). CLI 하드 게이트 실행,
  SHA-256 변조 차단 및 사용자 원문 대비 [1..N] TODO 1:1 완료 여부를 대조 판정한다.
---

# 읽기 전용 검증 게이트 (`sk-verifier`)

- **엄격한 읽기 전용:** 실행 전 `skill-kit gate --snapshot`, 종료 후 `skill-kit gate --verify-readonly`로 파일 무변조를 증명한다.
- **전수 대조:** 사용자 요청 `[1..N]` 전체가 실제 변경 파일과 매핑되었는지 대조하고, 누락 1건이라도 있으면 `REJECT`를 반환한다.
- **실측 판정:** `npx @jj2084jj/skill-kit gate` 실측 종료 코드 `0`만 `PASS`로 인정한다.
