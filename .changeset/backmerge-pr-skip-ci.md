---
"@spacevision-ai/release-toolkit-core": patch
---

백머지가 PR로 갈 때 `[skip ci]`가 없는 빈 커밋을 마지막에 얹는다. develop에 새 커밋이 없으면 `[skip ci]`가 붙은 릴리즈 커밋이 PR의 마지막 커밋이 되어 체크가 아예 만들어지지 않던 문제를 고친다. develop에 바로 push하는 저장소는 그대로다.
