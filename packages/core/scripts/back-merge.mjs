// packages/core/scripts/back-merge.mjs
// 릴리즈 뒤 main → develop 백머지. release-node·release-dart 액션이 함께 쓴다.
// git·gh 호출은 run으로 주입받는다.
//
// develop에 바로 push하고, 거부되면(required status check 등 보호 규칙) 병합 결과에 빈 커밋을 얹어
// 임시 브랜치에 올리고 develop 대상 PR로 남긴다. 보호 규칙이 없는 저장소는 예전처럼 바로 반영된다.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// execFileSync 오류는 출력이 stdout(병합 CONFLICT)·stderr(push 거부)에 나뉜다.
const errText = (err) =>
  [err?.stdout, err?.stderr].map((t) => String(t ?? "").trim()).filter(Boolean).join("\n") ||
  String(err?.message ?? err).trim();

// 다시 실행했을 때 같은 PR이 이미 있으면 그 PR을 쓴다.
function openPr(run, repo, branch, title, body) {
  try {
    return String(run("gh", ["pr", "create", "-R", repo, "--base", "develop", "--head", branch, "--title", title, "--body", body])).trim();
  } catch (err) {
    if (!errText(err).includes("already exists")) throw err;
    return String(run("gh", ["pr", "view", branch, "-R", repo, "--json", "url", "--jq", ".url"])).trim();
  }
}

export function backMerge({ run, repo, warn = console.warn }) {
  run("git", ["fetch", "origin"]);
  run("git", ["checkout", "-B", "develop", "origin/develop"]);
  // main이 릴리즈 후 최신. develop과 SHA가 어긋나도(과거 rebase 등) version/CHANGELOG는 main 채택해 충돌로 멈추지 않게 한다.
  run("git", ["merge", "origin/main", "--no-edit", "-X", "theirs"]);
  if (String(run("git", ["rev-list", "--count", "origin/develop..HEAD"])).trim() === "0") {
    return { mode: "noop" };
  }

  try {
    run("git", ["push", "origin", "HEAD:refs/heads/develop"]);
    return { mode: "push" };
  } catch (err) {
    warn(`develop 직접 push가 거부돼 PR로 올린다: ${errText(err)}`);
  }

  const main = String(run("git", ["rev-parse", "--short", "origin/main"])).trim();
  const branch = `chore/backmerge-${main}`;
  const title = `chore: main → develop 백머지 (${main})`;
  // develop에 새 커밋이 없으면 병합이 fast-forward라 `[skip ci]` 릴리즈 커밋이 PR의 head가 되고,
  // GitHub이 pull_request 워크플로를 아예 만들지 않는다. 표시가 없는 빈 커밋을 head로 둔다.
  // --no-verify: 쓰는 저장소의 커밋 훅(husky 등)이 이 커밋을 막지 않게 한다.
  run("git", ["commit", "--allow-empty", "--no-verify", "-m", title]);
  // CI가 만든 임시 브랜치. 다시 실행할 때 develop이 움직였어도 거부되지 않게 강제로 맞춘다.
  run("git", ["push", "origin", `+HEAD:refs/heads/${branch}`]);
  let url;
  try {
    url = openPr(
      run, repo, branch,
      title,
      [
        "릴리즈 뒤 main을 develop에 되돌리는 자동 백머지 PR입니다.",
        "develop 보호 규칙 때문에 직접 push하지 못해 PR로 올렸습니다. 병합 충돌은 `-X theirs`(main 채택)로 이미 풀려 있습니다.",
        "",
        "체크가 'Approve workflows to run' 대기로 멈춰 있으면 승인하세요 (기본 GITHUB_TOKEN으로 만든 PR). 체크가 통과하면 병합하세요.",
      ].join("\n"),
    );
  } catch (err) {
    // 기본 GITHUB_TOKEN은 저장소 설정 "Allow GitHub Actions to create and approve pull requests"가 꺼져 있으면 PR을 못 만든다.
    throw new Error(
      `백머지 PR 생성 실패: ${errText(err)}\n` +
      `브랜치 ${branch}는 올라가 있다. 수동으로 PR을 열거나(https://github.com/${repo}/compare/develop...${branch}), ` +
      "저장소 설정에서 'Allow GitHub Actions to create and approve pull requests'를 켜거나 back_merge_token(PAT/App 토큰)을 넘긴다.",
    );
  }
  let autoMerge = true;
  try {
    run("gh", ["pr", "merge", branch, "-R", repo, "--auto", "--merge"]);
  } catch (err) {
    autoMerge = false;
    warn(`자동 병합 설정 실패(수동 병합 필요): ${errText(err)}`);
  }
  return { mode: "pr", branch, url, autoMerge };
}

// ---- CLI ----
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });
  const warn = (msg) => console.log(`::warning title=Back-merge::${msg.replace(/\r?\n/g, "%0A")}`);
  let result;
  try {
    result = backMerge({ run, repo: process.env.GITHUB_REPOSITORY, warn });
  } catch (err) {
    console.log(`::error title=Back-merge::${errText(err).replace(/\r?\n/g, "%0A")}`);
    process.exit(1);
  }
  console.log(`back_merge=${result.mode}${result.url ? ` ${result.url}` : ""}`);
  if (result.mode === "pr") {
    warn(`백머지 PR을 열었다: ${result.url}${result.autoMerge ? " (체크 통과 시 자동 병합)" : " — 체크 확인 후 수동 병합 필요"}`);
  }
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `mode=${result.mode}\npr_url=${result.url ?? ""}\n`);
  }
}
