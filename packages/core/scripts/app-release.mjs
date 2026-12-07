// packages/core/scripts/app-release.mjs
// 앱 릴리즈 처리: start(초안) → end(태그·프리릴리즈·백머지) → publish(배포 요약·공개).
// AI 요약은 start에서 한 번만 한다(P2). git·gh 호출은 run으로 주입받는다.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compareVersion } from "./app-version.mjs";
import { parseCommits, readCommitLines, renderNotes } from "./app-release-notes.mjs";

const FIXES = "## 테스트 중 수정";

const notesFor = (run, repo, from, to) =>
  renderNotes(parseCommits(readCommitLines(from, to, run)), { repo });

// `gh release view/edit <tag>`는 태그로 찾는 API를 써서 태그 없는 초안을 못 찾는다.
// 목록 API에서 tag_name으로 고르고, 수정은 release id로 한다.
const findRelease = (run, repo, version) => {
  const out = run("gh", [
    "api", `repos/${repo}/releases`, "--paginate",
    "--jq", `.[] | select(.tag_name=="${version}") | {id, body, isDraft: .draft, isPrerelease: .prerelease}`,
  ]);
  const line = String(out ?? "").split("\n").find((l) => l.trim());
  return line ? JSON.parse(line) : null;
};

// fields: 문자열은 -f, 불리언은 -F(타입 유지), body는 파일로 넘긴다.
const patchRelease = (run, repo, id, { strings = {}, booleans = {}, bodyFile }) => {
  const args = ["api", "-X", "PATCH", `repos/${repo}/releases/${id}`];
  for (const [k, v] of Object.entries(strings)) args.push("-f", `${k}=${v}`);
  for (const [k, v] of Object.entries(booleans)) args.push("-F", `${k}=${v}`);
  if (bodyFile) args.push("-F", `body=@${bodyFile}`);
  run("gh", args);
};

export function startRelease({ run, repo, version, build, fromRef, startRef, polish, writeFile }) {
  const raw = notesFor(run, repo, fromRef, startRef);
  const compare = fromRef ? `\n\n**전체 변경 비교**: [\`${fromRef}...${startRef.slice(0, 7)}\`](https://github.com/${repo}/compare/${fromRef}...${startRef})` : "";
  // 커밋이 없으면 AI에 보낼 내용이 없다.
  const summary = raw ? polish(version, raw) : "변경 사항 없음";
  const file = writeFile(`${summary}${compare}`);
  const existing = findRelease(run, repo, version);
  if (existing) {
    patchRelease(run, repo, existing.id, { bodyFile: file });
  } else {
    run("gh", ["release", "create", version, "-R", repo, "--draft", "--title", version, "--target", startRef, "--notes-file", file]);
  }
  // pubspec은 로컬 빌드용 편의 값이다. 실패해도 초안 작업은 이미 끝났으니 경고만 남긴다.
  try {
    syncPubspec(run, repo, version, build);
  } catch (err) {
    // ::warning::은 Actions 실행 요약에 경고로 뜬다. 평문 로그로는 아무도 못 본다.
    console.warn(`::warning::pubspec 버전 맞춤 실패(건너뜀): ${String(err.message ?? err)}`);
  }
}

const VERSION_LINE = /^version:\s*(\S+)/m;

const readContent = (run, repo, ref) => {
  const f = JSON.parse(run("gh", ["api", `repos/${repo}/contents/pubspec.yaml?ref=${ref}`]));
  return { text: Buffer.from(f.content, "base64").toString("utf8"), sha: f.sha };
};

// develop의 pubspec `version:`을 `<버전>+<시작 빌드 번호>`로 맞추는 PR을 올린다.
// 작업 트리는 건드리지 않고 GitHub API만 쓴다. 버전이 거꾸로 가거나 이미 같으면 건너뛴다.
export function syncPubspec(run, repo, version, build) {
  if (!build) return { synced: false };
  const target = `${version}+${build}`;
  const develop = readContent(run, repo, "develop");
  const current = develop.text.match(VERSION_LINE)?.[1];
  if (!current) throw new Error("pubspec.yaml에 version 줄이 없음");
  const [curVersion, curBuild] = current.split("+");
  const order = compareVersion(curVersion, version);
  // 핫픽스는 develop보다 낮은 버전이다. 같은 버전이면 빌드 번호가 더 높을 때만 올린다.
  if (order > 0 || (order === 0 && Number(curBuild ?? 0) >= Number(build))) {
    console.log(`pubspec: develop ${current} >= ${target}, 건너뜀`);
    return { synced: false };
  }

  const branch = `chore/pubspec-${version}`;
  const head = JSON.parse(run("gh", ["api", `repos/${repo}/git/ref/heads/develop`])).object.sha;
  try {
    run("gh", ["api", "-X", "POST", `repos/${repo}/git/refs`, "-f", `ref=refs/heads/${branch}`, "-f", `sha=${head}`]);
  } catch (err) {
    if (!String(err.message ?? err).includes("already exists")) throw err;
    // 닫힌 PR이 남긴 브랜치는 옛 develop에 있다. 현재 develop으로 옮긴 뒤 고친다.
    run("gh", ["api", "-X", "PATCH", `repos/${repo}/git/refs/heads/${branch}`, "-f", `sha=${head}`, "-F", "force=true"]);
  }
  const onBranch = readContent(run, repo, branch);
  if (onBranch.text.match(VERSION_LINE)?.[1] !== target) {
    const next = onBranch.text.replace(VERSION_LINE, `version: ${target}`);
    run("gh", [
      "api", "-X", "PUT", `repos/${repo}/contents/pubspec.yaml`,
      "-f", `message=chore: pubspec 버전을 ${target}로 맞춤`,
      "-f", `content=${Buffer.from(next, "utf8").toString("base64")}`,
      "-f", `sha=${onBranch.sha}`,
      "-f", `branch=${branch}`,
    ]);
  }
  createPr(run, ["-R", repo, "--base", "develop", "--head", branch, "--title", `chore: pubspec 버전을 ${target}로 맞춤`, "--body", "테스트 시작 빌드에서 자동 생성한 PR입니다. pubspec 버전은 로컬 빌드용 값이며, 체크를 통과하면 자동 병합됩니다."]);
  try {
    run("gh", ["pr", "merge", branch, "-R", repo, "--auto", "--merge"]);
  } catch (err) {
    console.warn(`::warning::pubspec PR 자동 병합 설정 실패, PR 상태 확인 필요: ${String(err.message ?? err)}`);
  }
  return { synced: true };
}

export function withFixes(body, fixes) {
  const idx = body.indexOf(`\n\n${FIXES}`);
  const head = idx >= 0 ? body.slice(0, idx) : body;
  return `${head}\n\n${FIXES}\n\n${fixes || "없음"}`;
}

// 다시 실행했을 때 같은 PR이 이미 있으면 그대로 둔다.
function createPr(run, args) {
  try {
    run("gh", ["pr", "create", ...args]);
  } catch (err) {
    if (!String(err.message ?? err).includes("already exists")) throw err;
  }
}

function backMerge(run, repo, version, ref) {
  const title = `chore: main 백머지 (${version})`;
  if (ref.startsWith("hotfix/")) {
    for (const base of ["main", "develop"]) {
      createPr(run, ["-R", repo, "--base", base, "--head", ref, "--title", `${ref} → ${base} (${version})`, "--body", "핫픽스 사이클 종료로 자동 생성한 PR입니다."]);
    }
    return "pr";
  }
  // develop는 보호 규칙(required checks) 때문에 직접 push가 막힌다. 항상 PR로 올려
  // 체크를 통과시킨 뒤 자동 병합되게 하고, 충돌이면 사람이 해소한다.
  const branch = `chore/backmerge-${version}`;
  run("git", ["fetch", "origin", "main"]);
  // 다시 실행할 때 main이 움직였어도 거부되지 않게 강제로 맞춘다 (CI가 만든 임시 브랜치).
  run("git", ["push", "origin", `+origin/main:refs/heads/${branch}`]);
  createPr(run, ["-R", repo, "--base", "develop", "--head", branch, "--title", title, "--body", "테스트 종료 백머지 PR입니다. 체크를 통과하면 자동 병합되고, 충돌이 나면 수동으로 해소하세요."]);
  try {
    run("gh", ["pr", "merge", branch, "-R", repo, "--auto", "--merge"]);
  } catch (err) {
    console.warn(`자동 병합 설정 실패(수동 병합 필요): ${String(err.message ?? err)}`);
  }
  return "pr";
}

export function endRelease({ run, repo, version, startRef, finalRef, ref, writeFile }) {
  const current = findRelease(run, repo, version);
  const body = withFixes(current?.body ?? "", notesFor(run, repo, startRef, finalRef));
  const file = writeFile(body);

  // 출시 전 재테스트면 1.5.0 태그가 이전 최종 커밋에 있다. 공개 전이라 다시 만든다.
  if (run("git", ["ls-remote", "--tags", "origin", `refs/tags/${version}`]).trim()) {
    run("git", ["push", "origin", `:refs/tags/${version}`]);
  }
  run("git", ["tag", "-f", version, finalRef]);
  run("git", ["push", "origin", `refs/tags/${version}`]);
  if (current) {
    patchRelease(run, repo, current.id, {
      strings: { tag_name: version, target_commitish: finalRef },
      booleans: { draft: false, prerelease: true },
      bodyFile: file,
    });
  } else {
    // 시작 단계에서 초안을 못 만들었으면 여기서 프리릴리즈로 만든다.
    run("gh", ["release", "create", version, "-R", repo, "--prerelease", "--title", version, "--target", finalRef, "--notes-file", file]);
  }

  return { backMerge: backMerge(run, repo, version, ref) };
}

export function factsBlock({ build, startedAt, endedAt, releasedAt, testBuilds, fixes }) {
  return [
    "| 항목 | 값 |",
    "|------|----|",
    `| 출시 빌드 | ${build} |`,
    `| 테스트 시작 | ${startedAt} |`,
    `| 테스트 종료 | ${endedAt} |`,
    `| 출시 확인 | ${releasedAt} |`,
    `| 테스트 빌드 | ${testBuilds}회 |`,
    `| 테스트 중 수정 | ${fixes}건 |`,
  ].join("\n");
}

export function publishRelease({ run, repo, version, facts, writeFile }) {
  const current = findRelease(run, repo, version);
  if (!current || (!current.isPrerelease && !current.isDraft)) return { published: false };
  const file = writeFile(`${factsBlock(facts)}\n\n${current.body ?? ""}`);
  patchRelease(run, repo, current.id, {
    booleans: { draft: false, prerelease: false },
    strings: { make_latest: "true", name: `${version} · 빌드 ${facts.build}` },
    bodyFile: file,
  });
  return { published: true };
}

// ---- CLI ----
const here = dirname(fileURLToPath(import.meta.url));

// polish 일반 모드는 초안을 못 읽으므로 항상 --preview로 부른다. 키가 없거나 실패하면 원문을 쓴다.
function polishPreview(version, raw) {
  const r = spawnSync("node", [join(here, "polish-release-notes.mjs"), version, "--preview"], {
    encoding: "utf-8",
    env: { ...process.env, PREVIEW_NOTES: raw },
  });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : `## ${version} 요약\n\n${raw}`;
}

function tmpWriter() {
  const dir = mkdtempSync(join(tmpdir(), "app-release-"));
  let n = 0;
  return (text) => {
    const file = join(dir, `body-${n++}.md`);
    writeFileSync(file, text);
    return file;
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const stage = process.argv[2];
  const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf-8" });
  const base = {
    run,
    repo: process.env.GITHUB_REPOSITORY,
    version: process.env.APP_VERSION,
    build: process.env.APP_BUILD_NUMBER || null,
    fromRef: process.env.APP_FROM_REF || null,
    startRef: process.env.APP_START_REF,
    finalRef: process.env.APP_FINAL_REF,
    ref: process.env.APP_REF,
    polish: polishPreview,
    writeFile: tmpWriter(),
  };
  if (stage === "start") startRelease(base);
  else if (stage === "end") {
    const { backMerge } = endRelease(base);
    console.log(`back_merge=${backMerge}`);
  } else if (stage === "publish") {
    const facts = JSON.parse(process.env.APP_FACTS);
    const { published } = publishRelease({ ...base, facts });
    console.log(published ? `공개: ${base.version}` : `건너뜀: ${base.version} (이미 공개 또는 없음)`);
  } else {
    console.error("usage: app-release.mjs start|end|publish");
    process.exit(2);
  }
}
