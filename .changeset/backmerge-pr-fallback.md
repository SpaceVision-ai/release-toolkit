---
"@spacevision-ai/release-toolkit-core": minor
---

release-node·release-dart 액션의 main → develop 백머지가 develop 보호 규칙(required status check 등)에 거부되면 같은 병합 커밋을 `chore/backmerge-<sha>` 브랜치로 올려 develop 대상 PR을 열고 auto-merge를 건다. 보호 규칙이 없는 저장소는 예전처럼 바로 push한다. PR을 여는 토큰을 바꾸는 `back_merge_token` 입력을 더했다. auto-merge를 못 걸어도 릴리즈는 실패하지 않는다.

main·develop에만 있던 release-node의 `-X theirs` 병합(release → main 동기화, main → develop 백머지)도 함께 release에 들여 v0에 반영한다.
