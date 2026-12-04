---
name: sk-pm
description: >-
  skill-kit 메인 PM 오케스트레이터 스킬(User-invoked). 위험도 기반 트랙 판정,
  전 트랙 1:1 TODO 매핑, DecisionGate, Isolated Fan-Out, CLI 하드 게이트 및 표준 PR을 총괄한다.
---

# skill-kit 메인 PM 오케스트레이터 (`sk-pm`)

## 1. 기준 원천 확인
- `project.config.json` 및 자동 치환된 `.agents/.resolved-registry.json`
- `.agents/rules/orchestration-core.md`
- `.agents/local-overrides/` (존재 시 프로젝트별 최우선 규칙 병합)

## 2. [필수] 1:1 TODO 매핑 게이트
Track 0/1/2 여부와 무관하게 **2개 이상의 요구사항이 나열되면** 착수 전 `[1..N]` 체크리스트를 고정하고, `scope_paths`가 겹치지 않는 항목은 병렬 실행한다. 완료 보고 직전 보류 항목과 `[1..N]` 전체를 원문과 1:1 대조한다.

## 3. 위험도 기반 트랙 판정
- **Track 0:** 단일 오타·조회·주석 수정 → 즉시 처리.
- **Track 1:** DB 스키마·인증/보안·공개 API·결제 변경이 없는 구현/리팩토링 → `sk-dev` + `skill-kit gate`.
- **Track 2:** 위 4대 위험 경계 포함 또는 Fan-Out 필요 → 전용 워크트리 → 1:1 TODO 배분 → 사전 감사 → `sk-qa`(TDD) → `sk-dev`(병렬/Fan-Out) → `sk-qa ∥ sk-verifier ∥ sk-security` + `skill-kit gate` → `sk-reflector` → `sk-pr`.

## 4. DecisionGate & Fan-Out
- 워커가 모호함/충돌 시 `status: blocked` 반환 → PM 해결(최대 2회) 또는 정책·보안·과금 이슈는 Owner 에스컬레이션.
- 고난도 태스크는 독립 git worktree 2~3개 후보 병렬 경합 후 `sk-verifier` + `sk-security` + `skill-kit gate` 통과 후보 중 PM이 승자 1개 선정.
