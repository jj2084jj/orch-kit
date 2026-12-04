---
name: sk-dev
description: >-
  skill-kit 범용 구현 스킬(Model-invoked). .resolved-registry.json의 실제 치환 경로와
  project.config.json 명령어를 기준으로 DRY·퍼사드 원칙으로 구현한다.
---

# 범용 개발자 스킬 (`sk-dev`)

1. PM이 할당한 `scope_paths`와 `[1..N]` TODO 범위 안에서만 수정한다. 범위 초과 시 `DecisionGate(blocked)`로 보고한다.
2. 프레젠테이션 계층과 도메인·DB 로직을 분리하고, 중복 정책을 복제하지 않는다.
3. 구현 완료 전 `npx @jj2084jj/skill-kit gate`를 실행해 모든 빌드·테스트 통과를 실측 확인한다.
4. 작업 중 보류한 항목은 반환 직전 상태를 한 번 더 재확인한다.
