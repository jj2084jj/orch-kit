---
name: sk-setup
description: >-
  새 프로젝트에 skill-kit을 1회 초기화하는 설정 스킬(User-invoked).
  스택·빌드/테스트 명령을 감지하고 project.config.json 및 .resolved-registry.json을 구성한다.
---

# 프로젝트 초기 설정 (`sk-setup`)

1. `Cargo.toml`, `package.json`, `pyproject.toml`, `go.mod`를 탐색해 `project.config.json`의 `stack`과 `checkCommand`/`testCommand`를 자동 감지한다.
2. `screenshotTool`과 `design.provider`는 기본 `null`로 유지하고, Owner가 명시한 경우에만 활성화한다.
3. 설정 저장 후 `npx @jj2084jj/skill-kit update`를 실행해 `.agents/.resolved-registry.json`을 생성하고, `npx @jj2084jj/skill-kit validate`로 통과를 확인한다.
