---
"@spacevision-ai/release-toolkit-core": minor
---

app-release start 단계에서 develop의 pubspec.yaml `version:`을 `<버전>+<시작 빌드 번호>`로 맞추는 PR을 올리고 자동 병합을 켠다. action에 `build_number` 입력을 추가했다. develop 버전이 더 높거나 이미 같으면 건너뛰고, 실패해도 start 단계는 성공으로 둔다.
