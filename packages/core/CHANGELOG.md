# @spacevision-ai/release-toolkit-core

## 0.2.1

### Patch Changes

- [#19](https://github.com/SpaceVision-ai/release-toolkit/pull/19) [`d28db09`](https://github.com/SpaceVision-ai/release-toolkit/commit/d28db0907abad0b57d021dddcece88c1da805061) Thanks [@fupfin-sv](https://github.com/fupfin-sv)! - 백머지가 PR로 갈 때 `[skip ci]`가 없는 빈 커밋을 마지막에 얹는다. develop에 새 커밋이 없으면 `[skip ci]`가 붙은 릴리즈 커밋이 PR의 마지막 커밋이 되어 체크가 아예 만들어지지 않던 문제를 고친다. develop에 바로 push하는 저장소는 그대로다.

## 0.2.0

### Minor Changes

- [#14](https://github.com/SpaceVision-ai/release-toolkit/pull/14) [`7f6b4b6`](https://github.com/SpaceVision-ai/release-toolkit/commit/7f6b4b6771ad48b658c9392adccef39ee57f99c6) Thanks [@YoungJinJeong](https://github.com/YoungJinJeong)! - app-release start 단계에서 develop의 pubspec.yaml `version:`을 `<버전>+<시작 빌드 번호>`로 맞추는 PR을 올리고 자동 병합을 켠다. action에 `build_number` 입력을 추가했다. develop 버전이 더 높거나 이미 같으면 건너뛰고, 실패해도 start 단계는 성공으로 둔다.

## 0.1.0

### Minor Changes

- [#13](https://github.com/SpaceVision-ai/release-toolkit/pull/13) [`c4feaa3`](https://github.com/SpaceVision-ai/release-toolkit/commit/c4feaa3c50784284c5e09f2255fdeee11b70e14b) Thanks [@fupfin-sv](https://github.com/fupfin-sv)! - release-node·release-dart 액션의 main → develop 백머지가 develop 보호 규칙(required status check 등)에 거부되면 같은 병합 커밋을 `chore/backmerge-<sha>` 브랜치로 올려 develop 대상 PR을 열고 auto-merge를 건다. 보호 규칙이 없는 저장소는 예전처럼 바로 push한다. PR을 여는 토큰을 바꾸는 `back_merge_token` 입력을 더했다. auto-merge를 못 걸어도 릴리즈는 실패하지 않는다.

  main·develop에만 있던 release-node의 `-X theirs` 병합(release → main 동기화, main → develop 백머지)도 함께 release에 들여 v0에 반영한다.

## 0.0.2

### Patch Changes

- [#12](https://github.com/SpaceVision-ai/release-toolkit/pull/12) [`65e79a2`](https://github.com/SpaceVision-ai/release-toolkit/commit/65e79a24f0e06e1b8557f3d0b94aaa26f81e27f2) Thanks [@YoungJinJeong](https://github.com/YoungJinJeong)! - app-release 백머지를 develop 직접 push 대신 PR + 자동 병합으로 올린다. develop 보호 규칙(required checks)이 체크 없는 직접 push를 거부(GH006)해 백머지가 실패하던 문제를 고친다.

## 0.0.1

### Patch Changes

- [#2](https://github.com/SpaceVision-ai/release-toolkit/pull/2) [`ab6c994`](https://github.com/SpaceVision-ai/release-toolkit/commit/ab6c9940f69e0b9bdbfcd7999eff9bef9685cd8c) Thanks [@YoungJinJeong](https://github.com/YoungJinJeong)! - Dart/Flutter 릴리즈 자동화 sub-package 추가. core에 commitlint-base, preview-release 승격.

## 0.0.0

### Minor Changes

- [`2a51544`](https://github.com/SpaceVision-ai/release-toolkit/commit/2a515449ac52d976f7c9643ca7739ace155af577) Thanks [@kubrickcode](https://github.com/kubrickcode)! - monorepo 초기 0.1.0 release: stack-agnostic core(commit conventions + polish 스크립트)와 Node sub-package(semantic-release·commitlint base + preview 스크립트)가 첫 publish됨.
