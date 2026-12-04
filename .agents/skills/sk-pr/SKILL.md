---
name: sk-pr
description: >-
  표준 Git PR 본문 작성 스킬(Model-invoked). 1:1 TODO 대조표, AS-IS->TO-BE 스크린샷,
  Merge-Danger(One-Way vs Two-Way Door) 평가, 트레이드오프를 4개 필수 섹션으로 정리한다.
---

# 표준 Git PR 작성 스킬 (`sk-pr`)

1. **변경 내용:** 핵심 요약 + `[1..N]` 1:1 TODO 대조표 + `skill-kit gate` 실측 결과
2. **스크린샷 (AS-IS → TO-BE / TODO):** `project.config.json#orchestration.screenshotTool`이 설정된 경우 변경 전후 비교 (`null` 또는 비UI 작업은 `해당 없음` 사유 표기)
3. **이슈 및 리스크 (Merge-Danger):** `Two-Way Door` vs `One-Way Door` 판정, 영향 반경(Blast Radius), DecisionGate 내역, 잔여 리스크
4. **고민한 점:** 설계 트레이드오프, Fan-Out 대안 비교, `sk-reflector` 후보
