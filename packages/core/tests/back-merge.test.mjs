// packages/core/tests/back-merge.test.mjs
import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backMerge } from "../scripts/back-merge.mjs";

// 호출을 기록하고, 정해 둔 응답을 돌려주는 가짜 실행기
const fakeRun = (responses = {}) => {
  const calls = [];
  const run = (cmd, args) => {
    const line = [cmd, ...args].join(" ");
    calls.push(line);
    const key = Object.keys(responses).find((k) => line.startsWith(k));
    const v = key ? responses[key] : "";
    if (v instanceof Error) throw v;
    return v;
  };
  return { run, calls };
};

const rejected = () => Object.assign(new Error("Command failed: git push"), {
  stderr: "remote: error: GH013: Repository rule violations found for refs/heads/develop.\nremote: - Required status check \"lint\" is expected.",
});

const ahead = { "git rev-list --count": "3\n", "git rev-parse --short origin/main": "abc1234\n" };
const PR_PUSH = "git push origin +HEAD:refs/heads/chore/backmerge-abc1234";
const PR_CREATE = "gh pr create -R o/r --base develop --head chore/backmerge-abc1234";
const AUTO = "gh pr merge chore/backmerge-abc1234 -R o/r --auto --merge";

describe("backMerge", () => {
  it("develop 위에서 main을 -X theirs로 병합해 develop에 바로 push한다", () => {
    const { run, calls } = fakeRun(ahead);
    const result = backMerge({ run, repo: "o/r", warn: () => {} });
    expect(calls).toEqual([
      "git fetch origin",
      "git checkout -B develop origin/develop",
      "git merge origin/main --no-edit -X theirs",
      "git rev-list --count origin/develop..HEAD",
      "git push origin HEAD:refs/heads/develop",
    ]);
    expect(result).toEqual({ mode: "push" });
  });

  it("develop에 이미 main이 들어 있으면 아무것도 올리지 않는다", () => {
    const { run, calls } = fakeRun({ "git rev-list --count": "0\n" });
    const result = backMerge({ run, repo: "o/r", warn: () => {} });
    expect(calls.some((c) => c.startsWith("git push") || c.startsWith("gh "))).toBe(false);
    expect(result).toEqual({ mode: "noop" });
  });

  it("직접 push가 거부되면 병합 결과를 임시 브랜치로 올려 develop 대상 PR을 열고 자동 병합을 건다", () => {
    const warnings = [];
    const { run, calls } = fakeRun({
      ...ahead,
      "git push origin HEAD:refs/heads/develop": rejected(),
      "gh pr create": "https://github.com/o/r/pull/9\n",
    });
    const result = backMerge({ run, repo: "o/r", warn: (m) => warnings.push(m) });
    const i = (prefix) => calls.findIndex((c) => c.startsWith(prefix));
    expect(i(PR_PUSH)).toBeGreaterThan(i("git push origin HEAD:refs/heads/develop"));
    expect(i(PR_CREATE)).toBeGreaterThan(i(PR_PUSH));
    expect(i(AUTO)).toBeGreaterThan(i(PR_CREATE));
    expect(calls.find((c) => c.startsWith(PR_CREATE))).toContain("--title chore: main → develop 백머지 (abc1234)");
    expect(warnings[0]).toContain("Required status check");
    expect(result).toEqual({ mode: "pr", branch: "chore/backmerge-abc1234", url: "https://github.com/o/r/pull/9", autoMerge: true });
  });

  it("자동 병합을 못 걸어도(allow_auto_merge 꺼짐) PR은 남기고 실패하지 않는다", () => {
    const warnings = [];
    const { run } = fakeRun({
      ...ahead,
      "git push origin HEAD:refs/heads/develop": rejected(),
      "gh pr create": "https://github.com/o/r/pull/9\n",
      "gh pr merge": Object.assign(new Error("x"), { stderr: "Auto merge is not allowed for this repository" }),
    });
    const result = backMerge({ run, repo: "o/r", warn: (m) => warnings.push(m) });
    expect(result).toMatchObject({ mode: "pr", url: "https://github.com/o/r/pull/9", autoMerge: false });
    expect(warnings.at(-1)).toContain("Auto merge is not allowed");
  });

  it("다시 실행해 PR이 이미 있으면 그 PR을 쓴다", () => {
    const { run, calls } = fakeRun({
      ...ahead,
      "git push origin HEAD:refs/heads/develop": rejected(),
      "gh pr create": Object.assign(new Error("x"), { stderr: "a pull request for branch \"chore/backmerge-abc1234\" into branch \"develop\" already exists" }),
      "gh pr view chore/backmerge-abc1234": "https://github.com/o/r/pull/9\n",
    });
    const result = backMerge({ run, repo: "o/r", warn: () => {} });
    expect(calls).toContain(AUTO);
    expect(result.url).toBe("https://github.com/o/r/pull/9");
  });

  it("PR을 못 만들면 원인과 수동 PR 링크를 담아 실패한다", () => {
    const { run } = fakeRun({
      ...ahead,
      "git push origin HEAD:refs/heads/develop": rejected(),
      "gh pr create": Object.assign(new Error("x"), { stderr: "GitHub Actions is not permitted to create or approve pull requests." }),
    });
    expect(() => backMerge({ run, repo: "o/r", warn: () => {} })).toThrow(
      /not permitted[\s\S]*compare\/develop\.\.\.chore\/backmerge-abc1234[\s\S]*back_merge_token/,
    );
  });
});

describe("backMerge (실제 git)", () => {
  const RELEASE = "chore(release): 1.1.0 [skip ci]";
  let dir;
  let git;

  // develop은 1.0.0에 머물고 main만 릴리즈 커밋으로 앞선 저장소. 백머지가 fast-forward가 된다.
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "back-merge-"));
    const origin = join(dir, "origin.git");
    const work = join(dir, "work");
    const env = {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
    };
    execFileSync("git", ["init", "-q", "--bare", origin], { env });
    execFileSync("git", ["init", "-q", "-b", "main", work], { env });
    git = (...args) => execFileSync("git", args, { cwd: work, env, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    git("remote", "add", "origin", origin);
    git("commit", "-q", "--allow-empty", "-m", "chore(release): 1.0.0 [skip ci]");
    git("push", "-q", "origin", "main", "main:develop");
    writeFileSync(join(work, "CHANGELOG.md"), "1.1.0\n");
    git("add", "CHANGELOG.md");
    git("commit", "-q", "-m", RELEASE);
    git("push", "-q", "origin", "main");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const runWith = (protectedDevelop) => (cmd, args) => {
    if (cmd === "gh") return "https://github.com/o/r/pull/9\n";
    if (protectedDevelop && args.includes("HEAD:refs/heads/develop")) throw rejected();
    return git(...args);
  };

  it("PR 브랜치의 마지막 커밋에 [skip ci]가 없고, 내용은 main과 같다", () => {
    const { branch } = backMerge({ run: runWith(true), repo: "o/r", warn: () => {} });
    git("fetch", "-q", "origin");
    expect(git("log", "-1", "--format=%B", `origin/${branch}`)).not.toMatch(/skip ci/);
    expect(git("diff", "origin/main", `origin/${branch}`)).toBe("");
    expect(git("merge-base", "--is-ancestor", "origin/main", `origin/${branch}`)).toBe("");
  });

  it("쓰는 저장소의 커밋 훅이 백머지를 막지 않는다", () => {
    const hooks = join(dir, "hooks");
    mkdirSync(hooks);
    writeFileSync(join(hooks, "commit-msg"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    git("config", "core.hooksPath", hooks);
    expect(backMerge({ run: runWith(true), repo: "o/r", warn: () => {} }).mode).toBe("pr");
  });

  it("바로 push할 수 있으면 커밋을 덧붙이지 않는다", () => {
    expect(backMerge({ run: runWith(false), repo: "o/r", warn: () => {} })).toEqual({ mode: "push" });
    git("fetch", "-q", "origin");
    expect(git("rev-parse", "origin/develop")).toBe(git("rev-parse", "origin/main"));
  });
});

describe.each(["release-node", "release-dart"])("actions/%s/action.yml", (name) => {
  const yml = readFileSync(join(import.meta.dirname, "../../../actions", name, "action.yml"), "utf-8");

  it("백머지를 공용 스크립트로 돌리고 PR 토큰을 back_merge_token으로 바꿀 수 있다", () => {
    expect(yml).toContain('run: node "$GITHUB_ACTION_PATH/../../packages/core/scripts/back-merge.mjs"');
    expect(yml).toMatch(/GH_TOKEN: \$\{\{ inputs\.back_merge_token \|\| /);
    expect(yml).not.toMatch(/git push origin develop/);
  });

  it("백머지가 PR로 갔으면 dev 배포를 develop에 걸지 않는다", () => {
    const step = yml.slice(yml.indexOf("Trigger dev deploy workflow"));
    expect(step).toContain("steps.back_merge.outputs.mode != 'pr'");
  });
});
