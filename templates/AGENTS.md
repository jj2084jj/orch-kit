# 프로젝트 에이전트 공통 지침 (skill-kit v1.1)

- **프로젝트 설정:** `project.config.json`
- **자동 치환 레지스트리:** `.agents/.resolved-registry.json` (원본: `.agents/orchestration/registry.json`)
- **공통 규칙:** `.agents/rules/orchestration-core.md`
- **프로젝트 커스텀 오버라이드:** `.agents/local-overrides/` (`skill-kit update` 시 보존)

## 핵심 불변식
1. **1:1 TODO 매핑 (전 트랙):** 2개 이상 수정·구현 요청 시 착수 전 `[1..N]` 체크리스트 고정, 완료 직전 원문과 전수 대조.
2. **위험도 기반 트랙:** DB 스키마·인증/보안·공개 API·결제 변경 시 Track 2 풀 오케스트레이션.
3. **CLI 하드 게이트:** 완료 전 `npx @jj2084jj/skill-kit gate` 실측 통과 필수.
4. **네임스페이스 격리:** 모든 내장 스킬은 `sk-*` 접두어를 사용해 외부 스킬팩(`mattpocock/skills`, `anthropics/skills`)과 충돌하지 않는다.
