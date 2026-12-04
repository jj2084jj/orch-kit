---
trigger: always_on
---

# skill-kit 오케스트레이션 공통 규칙 (v1.1)

모든 에이전트는 `project.config.json`과 자동 치환된 `.agents/.resolved-registry.json`을 기준으로 동작한다. 프로젝트별 커스텀 오버라이드가 `.agents/local-overrides/`에 있으면 최우선으로 병합 적용한다.

## 1. [필수] 1:1 TODO 매핑 및 누락 방지 게이트 (전 트랙 공통)
- **적용 대상:** Track 0/1/2 구분 없이 **2개 이상의 수정·구현·점검 항목이 나열된 모든 요청**.
- **착수 전 고정:** 모든 요구사항에 `[1..N]` 번호와 `scope_paths`, `acceptance`를 부여해 먼저 확정한다. 경로가 겹치지 않는 항목은 병렬 처리한다.
- **완료 전 전수 대조:** 보고 직전 보류(Blocked) 항목을 재확인하고, `[1..N]` 전체를 사용자 원문과 1:1 대조해 누락 0건을 확인한다.

## 2. 위험도 기반 트랙 판정 (Risk-Based Triage)
- **Track 0 (즉시 처리):** 단일 오타·조회·주석 수정.
- **Track 1 (저위험 직행):** 파일 개수와 무관하게 **DB 스키마, 인증/권한/보안 경계, 공개 API/프로토콜 계약, 결제/외부 발행**을 건드리지 않는 기능 수정·리네이밍·리팩토링. (단, 2개 이상 요청 시 §1 TODO 매핑 필수 + `skill-kit gate` 통과 필수)
- **Track 2 (고위험 풀 오케스트레이션):** 위 4대 위험 경계 중 하나라도 포함되거나 병렬 Fan-Out이 필요한 작업 → 전용 워크트리 → 1:1 TODO 배분 → 사전 감사 → TDD → 구현 → `qa ∥ verifier ∥ security` + `skill-kit gate` → `sk-reflector` → `sk-pr`.

## 3. CLI 하드 게이트 및 읽기 전용 SHA-256 가드 (Fail-Closed)
- 프롬프트 약속에만 의존하지 않고, `npx @jj2084jj/skill-kit gate`로 실제 빌드·테스트를 통과해야 완료로 인정한다.
- `verifier`, `security`, `reflector` 실행 전후로 `skill-kit gate --snapshot` / `--verify-readonly`를 사용해 파일 변조가 1바이트라도 감지되면 즉시 실패 처리한다.

## 4. 네임스페이스 격리 및 외부 스킬팩 공존
- `skill-kit`의 모든 스킬은 `sk-*` 접두어를 사용하여 `mattpocock/skills`(`retro`, `pr`, `tdd` 등) 및 `anthropics/skills`와 이름 충돌을 방지한다.
- 프로젝트별 커스터마이징은 `.agents/local-overrides/`에만 작성하여 `skill-kit update` 시 덮어쓰기 손실을 막는다.
