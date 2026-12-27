# 자식 Node 레포 onboarding 가이드

composite action(`SpaceVision-ai/release-toolkit/actions/release-node@v0`) 방식으로 릴리즈 자동화를 적용하는 절차. toolkit 패키지를 직접 install할 필요 없으며 로컬 개발자에게 추가 셋업이 없다.

## 1. 사전 조건

- Node.js ≥18.20, pnpm 사용 레포
- GitHub 레포 secret `OPENAI_API_KEY` 설정
- `release`, `main`, `develop` 브랜치 흐름 (또는 동등)

## 2. 셋업 5단계

### 2.1 `.releaserc.cjs` 작성

가장 단순한 형태:

```js
module.exports = require('@spacevision-ai/release-toolkit-node/config/releaserc-base');
```

레포별 override가 필요하면 spread + plugins map:

```js
const base = require('@spacevision-ai/release-toolkit-node/config/releaserc-base');

module.exports = {
  ...base,
  tagFormat: '${version}', // 기본값 v${version} 대신 사용하고 싶을 때
  plugins: base.plugins.map(p => {
    if (Array.isArray(p) && p[0] === '@semantic-release/git') {
      return ['@semantic-release/git', {
        ...p[1],
        assets: ['package.json', 'CHANGELOG.md'], // pnpm-lock.yaml 제외하는 경우
      }];
    }
    return p;
  }),
};
```

### 2.2 `.releaserc.preview.cjs` 작성

```js
module.exports = require('@spacevision-ai/release-toolkit-node/config/releaserc-preview-base');
```

### 2.3 `commitlint.config.cjs` 작성

```js
module.exports = require('@spacevision-ai/release-toolkit-node/config/commitlint-base');
```

추가 규칙이 필요하면:

```js
const base = require('@spacevision-ai/release-toolkit-node/config/commitlint-base');

module.exports = {
  ...base,
  rules: {
    ...base.rules,
    'subject-min-length': [2, 'always', 5],
  },
};
```

### 2.4 wrapper workflow 작성

`.github/workflows/release.yml`:

```yaml
name: Release
on:
  push:
    branches: [release]
concurrency:
  group: release
  cancel-in-progress: false
permissions:
  contents: write
  issues: write
  pull-requests: write
  packages: read
jobs:
  release:
    if: ${{ !contains(github.event.head_commit.message, 'skip ci') }}
    runs-on: ubuntu-latest
    steps:
      - uses: SpaceVision-ai/release-toolkit/actions/release-node@v0
        with:
          pnpm_version: '10.33.0'   # 생략 가능 (packageManager 필드 사용)
          run_lint: 'true'           # 필요 시
          run_test: 'true'           # 필요 시
          trigger_deploy_workflow: 'deploy-prod.yml'   # 필요 시
          trigger_dev_deploy_workflow: 'deploy-dev.yml' # 필요 시
          github_token: ${{ secrets.GITHUB_TOKEN }}
          # back_merge_token: ${{ secrets.BACK_MERGE_TOKEN }}  # develop에 required check를 걸었을 때만 (2.6 참고)
          openai_api_key: ${{ secrets.OPENAI_API_KEY }}
```

`.github/workflows/pr-preview.yml`:

```yaml
name: Release Preview
on:
  pull_request:
    branches: [release]
    types: [opened, synchronize, reopened]
permissions:
  contents: read
  pull-requests: write
  packages: read
jobs:
  preview:
    runs-on: ubuntu-latest
    steps:
      - uses: SpaceVision-ai/release-toolkit/actions/pr-preview-node@v0
        with:
          pnpm_version: '10.33.0'   # 생략 가능
          github_token: ${{ secrets.GITHUB_TOKEN }}
          openai_api_key: ${{ secrets.OPENAI_API_KEY }}
```

**`@v0`** 은 toolkit이 0.x 동안 따라가는 major tag. toolkit이 1.0.0을 끊으면 `@v1`로 교체.

**`packages: read`**: composite action이 내부에서 toolkit 패키지를 사용할 때 GITHUB_TOKEN 인증에 필요. 없으면 403 발생.

### 2.5 `.releaserc.cjs` 등이 참조하는 toolkit은 자동 제공

wrapper workflow에서 composite action이 실행되면, toolkit 레포가 runner에 다운로드되어 `node_modules/@spacevision-ai/release-toolkit-{core,node}` symlink가 자동 생성된다. 별도 npm install이나 `.npmrc` auth 설정이 필요 없다.

### 2.6 develop 보호 규칙과 백머지

릴리즈 마지막에 main을 develop에 `-X theirs`(main 채택)로 병합해 **develop에 바로 push**한다. develop에 required status check 같은 보호 규칙이 있어 push가 거부되면, 병합 결과를 `chore/backmerge-<main SHA>` 브랜치로 올리고 **develop 대상 PR**을 연 뒤 auto-merge를 걸어 둔다. 보호 규칙이 없는 저장소는 지금처럼 바로 반영되므로 설정을 바꿀 것이 없다.

PR로 갈 때 알아 둘 것:

- **PR을 누가 여는가.** 기본 `GITHUB_TOKEN`으로 PR을 열려면 저장소 Settings → Actions → General의 "Allow GitHub Actions to create and approve pull requests"를 켜야 한다. 꺼져 있으면 백머지 단계가 실패하고, 오류에 수동 PR 링크가 남는다(릴리즈·main 동기화는 이미 끝난 뒤다).
- **체크가 도는가.** PR의 마지막 커밋에 `[skip ci]`가 있으면 GitHub이 체크를 아예 만들지 않는다. 릴리즈 커밋이 그대로 마지막 커밋이 되지 않도록 빈 커밋을 하나 얹는다. `GITHUB_TOKEN`으로 연 PR의 `pull_request` 워크플로는 "Approve workflows to run" 승인 대기로 만들어진다. 쓰기 권한자가 승인하면 돌고, 그 결과가 required check를 채운다. 승인 없이 바로 돌게 하려면 `back_merge_token`에 PAT 또는 GitHub App 토큰(contents·pull-requests 쓰기)을 넘긴다.
- **`workflow_dispatch`로는 못 채운다.** PR head 브랜치에 `workflow_dispatch`로 돌린 잡의 체크는 이름이 같아도 required check로 인정되지 않는다([GitHub 문서](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks#checks-from-some-workflow-jobs-are-not-evaluated)).
- **병합.** 저장소에 auto-merge가 꺼져 있으면 경고만 남기고 릴리즈는 성공으로 끝난다. 체크 통과 뒤 사람이 병합한다.
- **dev 배포.** 백머지가 PR로 가면 `trigger_dev_deploy_workflow`는 돌리지 않는다(develop이 아직 그대로라서). develop push로 도는 배포라면 PR 병합 때 돈다. auto-merge를 `GITHUB_TOKEN`으로 걸었다면 그 병합 push는 다른 워크플로를 실행하지 않으므로, 배포가 필요하면 손으로 돌린다.

### 2.7 main·develop 직접 push가 막힌 레포 (조직 규칙 secret-scan-required)

조직 규칙이 main·develop 직접 push를 막으면 `GITHUB_TOKEN`으로는 main 동기화·백머지가 거부된다(GH013). 규칙 우회자인 조직 앱(svai-automation)의 토큰으로 올린다.

- 키는 레포의 `release` 환경(배포 브랜치 release 제한)에 비밀값 `RELEASE_APP_PRIVATE_KEY`, 변수 `RELEASE_APP_CLIENT_ID`로 둔다. 넣는 명령은 secret-guard의 `just automation-app-key-put <레포> release release`다.
- composite action: 잡에 `environment: release`를 두고 `actions/create-github-app-token`으로 만든 토큰을 `github_token`에 넘긴다(partner-api-gateway `release.yml`이 예시).
- reusable workflow(`release-node.yml`·`release-dart.yml`): `with: app_environment: release`만 넘긴다. 워크플로가 그 환경에서 토큰을 만든다. 비워 두면 지금처럼 `GITHUB_TOKEN`을 쓴다.
- 앱 토큰으로 올린 push·태그·GitHub 릴리스는 `GITHUB_TOKEN`과 달리 다른 워크플로를 깨운다. 켜기 전에 확인한다.
  - main·develop `on: push`로 도는 배포가 있으면 `trigger_deploy_workflow`·`trigger_dev_deploy_workflow`를 비운다. 둘 다 두면 배포가 두 번 돈다.
  - `on: push: tags`·`on: release`로 도는 워크플로가 있으면 릴리스마다 돌기 시작한다.

## 3. 비상 시 toolkit 버전 pin

toolkit `vX.Y.Z`에서 회귀 발견 시:

- 자식 레포 wrapper workflow의 `@v0` 또는 `@v1`을 정확한 patch tag(예: `@v0.1.2`)로 변경
- toolkit 측 fix-forward release를 기다린 뒤 major 트랙으로 복귀

## 4. 토큰·권한 체크리스트

- [ ] 레포 secret `OPENAI_API_KEY` 설정 (또는 organization-level)
- [ ] wrapper workflow의 `permissions.packages: read`
- [ ] release 브랜치 push가 가능한 branch protection 설정 (있다면 `github-actions[bot]` 예외)
- [ ] main·develop 직접 push가 막힌 레포라면: `release` 환경에 앱 키를 넣고 앱 토큰 넘기기 (2.7)
- [ ] develop에 required check를 걸었다면: "Allow GitHub Actions to create and approve pull requests" 켜기, 또는 `back_merge_token` 넘기기 (2.6)
