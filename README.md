<div align="center">

<h1>skill-kit</h1>

<p>
  <a href="#quick-start">quick start</a> ·
  <a href="#architecture">architecture</a> ·
  <a href="#skills">skills</a> ·
  <a href="#external-packs">external packs</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Version-v1.1.0-0A2540?style=flat-square" alt="Version" />
  <img src="https://img.shields.io/badge/Namespace-sk--*-635BFF?style=flat-square" alt="Namespace" />
  <img src="https://img.shields.io/badge/Gate-CLI%20Hard%20Gate%20%2B%20SHA--256-007362?style=flat-square" alt="Hard Gate" />
  <img src="https://img.shields.io/badge/License-MIT-DF1B41?style=flat-square" alt="MIT" />
</p>

<p><strong>어떤 프로젝트에든 바로 꽂아 쓰는 범용 멀티 에이전트 오케스트레이션 키트 입니다</strong></p>

</div>

**전 트랙 1:1 TODO 누락 방지 게이트** — Track 0/1/2 여부와 무관하게 2개 이상의 요청이 들어오면 착수 전 `[1..N]` 체크리스트를 고정하고, 완료 직전 원문과 전수 대조해 누락 0건을 보장합니다. [rules →](./.agents/rules/orchestration-core.md)

**CLI 하드 게이트 & 읽기 전용 SHA-256 가드** — 프롬프트 약속에만 의존하지 않습니다. `skill-kit gate`가 `project.config.json`의 빌드·테스트를 실제 실행하고, `--snapshot` / `--verify-readonly`로 읽기 전용 에이전트의 파일 변조를 기계적으로 차단합니다. [cli →](./bin/cli.mjs)

**`sk-*` 네임스페이스 격리** — `sk-pm`, `sk-dev`, `sk-verifier`, `sk-retro` 등 모든 내장 스킬에 `sk-` 접두어를 적용해 `mattpocock/skills`, `anthropics/skills`와 함께 설치해도 충돌하지 않습니다.

**자동 변수 치환 & 안전한 업데이트** — `init` / `update` 시 `project.config.json`의 경로를 `.agents/.resolved-registry.json`에 자동 치환하며, `.agents/local-overrides/`는 업데이트 시에도 덮어쓰지 않고 보존합니다.

**위험도 기반 트랙 판정** — 파일 개수가 아니라 DB 스키마·인증/보안·공개 API·결제 변경 여부로 Track 1과 Track 2를 판정해 불필요한 토큰 소모를 줄입니다.

## quick start

~~~bash
# 1. 새 프로젝트에 설치 (+ .resolved-registry.json 자동 생성)
npx @jj2084jj/skill-kit init

# 2. 규칙·스킬 최신화 (project.config.json 및 local-overrides 보존)
npx @jj2084jj/skill-kit update

# 3. 빌드·테스트 하드 게이트 실행
npx @jj2084jj/skill-kit gate
~~~

## external packs

~~~bash
# Anthropic 공식 스킬팩 (Apache 2.0)
/plugin marketplace add anthropics/skills
/plugin install document-skills@anthropic-agent-skills

# Matt Pocock 엔지니어링 스킬팩 (MIT)
npx skills@latest add mattpocock/skills
~~~

## architecture

~~~text
skill-kit/
├── .claude-plugin/                  # Claude Code 플러그인 / 마켓플레이스 매니페스트
├── .agents/
│   ├── orchestration/registry.json  # 역할·권한·위험도 트랙·1:1 TODO 게이트 SSOT
│   ├── rules/orchestration-core.md  # 전 에이전트 공통 규칙
│   ├── local-overrides/             # 프로젝트별 커스텀 오버라이드 (update 시 보존)
│   └── skills/                      # User-invoked 4종 + Model-invoked 6종 (sk-*)
├── bin/cli.mjs                      # init / update / gate (--snapshot, --verify-readonly) / validate
├── templates/                       # project.config.json (외부 도구 null 중립), AGENTS.md, CLAUDE.md
└── scripts/                         # install.sh, validate-kit.mjs
~~~

## skills

| 분류 | 스킬 | 핵심 역할 |
| :--- | :--- | :--- |
| **User-invoked** | `sk-pm` | 위험도 트랙 판정, 1:1 TODO 매핑, DecisionGate, Fan-Out 총괄 |
| **User-invoked** | `sk-setup` | 스택·명령어 자동 감지 및 `project.config.json` 초기화 |
| **User-invoked** | `sk-arch` | 얕은 모듈·중복 경계 점검 및 Deep Module 개선안 도출 |
| **User-invoked** | `sk-retro` | 세션 종료 후 에이전트 환경 회고 및 개선 제안 |
| **Model-invoked** | `sk-dev`, `sk-qa`, `sk-verifier`, `sk-security`, `sk-reflector`, `sk-pr` | 구현·TDD·읽기 전용 검증/보안/성찰·표준 PR |
