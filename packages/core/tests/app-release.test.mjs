// packages/core/tests/app-release.test.mjs
import { describe, it, expect } from "vitest";
import { startRelease, syncPubspec, endRelease, publishRelease, withFixes, factsBlock } from "../scripts/app-release.mjs";

// 호출을 기록하고, 정해 둔 응답을 돌려주는 가짜 실행기
const fakeRun = (responses = {}) => {
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    const key = Object.keys(responses).find((k) => [cmd, ...args].join(" ").startsWith(k));
    const v = key ? responses[key] : "";
    if (v instanceof Error) throw v;
    return v;
  };
  return { run, calls };
};

const ctx = (over = {}) => ({
  repo: "o/r",
  version: "1.5.0",
  fromRef: "1.4.0",
  startRef: "S",
  finalRef: "F",
  ref: "main",
  polish: (version, raw) => `## ${version} 요약\n\n${raw}`,
  writeFile: () => "/tmp/body.md",
  ...over,
});

describe("startRelease", () => {
  it("범위에 커밋이 없으면 AI에 보내지 않고 '변경 사항 없음'을 쓴다", () => {
    const { run } = fakeRun({ "git log": "", "gh api repos/o/r/releases --paginate": "" });
    let polished = 0;
    let written = "";
    startRelease(ctx({ run, polish: () => { polished++; return "x"; }, writeFile: (t) => { written = t; return "/tmp/body.md"; } }));
    expect(polished).toBe(0);
    expect(written.startsWith("변경 사항 없음")).toBe(true);
  });

  it("릴리즈가 없으면 초안을 만든다", () => {
    const { run, calls } = fakeRun({
      "git log 1.4.0..S": "aaaaaaa1\tfeat: 기능\n",
      "gh api repos/o/r/releases --paginate": "",
    });
    startRelease(ctx({ run }));
    expect(calls.at(-1)).toBe(
      "gh release create 1.5.0 -R o/r --draft --title 1.5.0 --target S --notes-file /tmp/body.md",
    );
  });

  it("이미 있으면(재테스트) 본문만 고친다", () => {
    const { run, calls } = fakeRun({
      "git log 1.4.0..S": "aaaaaaa1\tfeat: 기능\n",
      "gh api repos/o/r/releases --paginate": '{"id":7,"body":"요약","isDraft":true,"isPrerelease":false}',
    });
    startRelease(ctx({ run }));
    expect(calls.at(-1)).toBe("gh api -X PATCH repos/o/r/releases/7 -F body=@/tmp/body.md");
  });
});

describe("release lookup", () => {
  it("태그 없는 초안도 찾도록 목록 API에서 tag_name으로 고른다", () => {
    const { run, calls } = fakeRun({ "git log": "aaaaaaa1\tfeat: 기능\n", "gh api repos/o/r/releases --paginate": "" });
    startRelease(ctx({ run }));
    expect(calls).toContain(
      'gh api repos/o/r/releases --paginate --jq .[] | select(.tag_name=="1.5.0") | {id, body, isDraft: .draft, isPrerelease: .prerelease}',
    );
  });

  it("종료 때 릴리즈가 없으면(시작 실패) 프리릴리즈로 새로 만든다", () => {
    const { run, calls } = fakeRun({ "gh api repos/o/r/releases --paginate": "" });
    endRelease(ctx({ run }));
    expect(calls).toContain("gh release create 1.5.0 -R o/r --prerelease --title 1.5.0 --target F --notes-file /tmp/body.md");
  });
});

describe("withFixes", () => {
  it("이전 '테스트 중 수정' 절을 지우고 새로 붙인다", () => {
    const body = "요약\n\n## 테스트 중 수정\n\n- 옛것";
    expect(withFixes(body, "- 새것")).toBe("요약\n\n## 테스트 중 수정\n\n- 새것");
  });
  it("수정이 없으면 '없음'", () => {
    expect(withFixes("요약", "")).toBe("요약\n\n## 테스트 중 수정\n\n없음");
  });
});

describe("endRelease", () => {
  it("태그를 최종 커밋에 찍고 프리릴리즈로 바꾸고 develop 백머지 PR을 자동 병합으로 올린다", () => {
    const { run, calls } = fakeRun({
      "gh api repos/o/r/releases --paginate": '{"id":7,"body":"요약","isDraft":true,"isPrerelease":false}',
      "git log S..F": "",
      "git ls-remote": "",
    });
    const result = endRelease(ctx({ run }));
    expect(calls).toEqual(expect.arrayContaining([
      "git tag -f 1.5.0 F",
      "git push origin refs/tags/1.5.0",
      "gh api -X PATCH repos/o/r/releases/7 -f tag_name=1.5.0 -f target_commitish=F -F draft=false -F prerelease=true -F body=@/tmp/body.md",
      "git push origin +origin/main:refs/heads/chore/backmerge-1.5.0",
      "gh pr create -R o/r --base develop --head chore/backmerge-1.5.0 --title chore: main 백머지 (1.5.0) --body 테스트 종료 백머지 PR입니다. 체크를 통과하면 자동 병합되고, 충돌이 나면 수동으로 해소하세요.",
      "gh pr merge chore/backmerge-1.5.0 -R o/r --auto --merge",
    ]));
    expect(calls).not.toContain("git push origin HEAD:develop");
    expect(result.backMerge).toBe("pr");
  });

  it("재테스트라 원격 태그가 이미 있으면 먼저 지운다", () => {
    const { run, calls } = fakeRun({
      "gh api repos/o/r/releases --paginate": '{"id":7,"body":"요약","isDraft":true,"isPrerelease":false}',
      "git ls-remote": "abc\trefs/tags/1.5.0\n",
    });
    endRelease(ctx({ run }));
    expect(calls.indexOf("git push origin :refs/tags/1.5.0")).toBeLessThan(
      calls.indexOf("git push origin refs/tags/1.5.0"),
    );
  });

  it("자동 병합 설정이 실패해도 PR은 남기고 릴리즈를 끝낸다", () => {
    const { run, calls } = fakeRun({
      "gh api repos/o/r/releases --paginate": '{"id":7,"body":"요약","isDraft":true,"isPrerelease":false}',
      "gh pr merge": new Error("Auto-merge is not allowed for this repository"),
    });
    const result = endRelease(ctx({ run }));
    expect(calls).toContain("gh pr create -R o/r --base develop --head chore/backmerge-1.5.0 --title chore: main 백머지 (1.5.0) --body 테스트 종료 백머지 PR입니다. 체크를 통과하면 자동 병합되고, 충돌이 나면 수동으로 해소하세요.");
    expect(result.backMerge).toBe("pr");
  });

  it("핫픽스는 main·develop으로 PR을 만든다", () => {
    const { run, calls } = fakeRun({ "gh api repos/o/r/releases --paginate": '{"id":8,"body":"요약","isDraft":true,"isPrerelease":false}' });
    endRelease(ctx({ run, version: "1.5.1", ref: "hotfix/login" }));
    expect(calls.filter((c) => c.startsWith("gh pr create"))).toHaveLength(2);
  });
});

describe("publishRelease", () => {
  it("본문이 null이어도 'null' 글자가 들어가지 않는다", () => {
    const { run } = fakeRun({ "gh api repos/o/r/releases --paginate": '{"id":7,"body":null,"isDraft":false,"isPrerelease":true}' });
    let written = "";
    publishRelease(ctx({ run, facts: { build: 48 }, writeFile: (t) => { written = t; return "/tmp/body.md"; } }));
    expect(written).not.toContain("null");
  });

  it("사이클 정보를 앞에 붙이고 공개한다", () => {
    const { run, calls } = fakeRun({ "gh api repos/o/r/releases --paginate": '{"id":7,"body":"요약","isDraft":false,"isPrerelease":true}' });
    publishRelease(ctx({ run, facts: { build: 48, startedAt: "2026-10-24", endedAt: "2026-10-27", releasedAt: "2026-10-28", testBuilds: 3, fixes: 2 } }));
    expect(calls.at(-1)).toBe(
      "gh api -X PATCH repos/o/r/releases/7 -f make_latest=true -f name=1.5.0 · 빌드 48 -F draft=false -F prerelease=false -F body=@/tmp/body.md",
    );
  });

  it("이미 공개됐으면 아무것도 안 한다", () => {
    const { run, calls } = fakeRun({ "gh api repos/o/r/releases --paginate": '{"id":7,"body":"요약","isDraft":false,"isPrerelease":false}' });
    publishRelease(ctx({ run, facts: { build: 48 } }));
    expect(calls.some((c) => c.startsWith("gh api -X PATCH"))).toBe(false);
  });
});

describe("factsBlock", () => {
  it("사이클 정보를 표로 만든다", () => {
    expect(factsBlock({ build: 48, startedAt: "a", endedAt: "b", releasedAt: "c", testBuilds: 3, fixes: 2 })).toContain("| 출시 빌드 | 48 |");
  });
});

describe("syncPubspec (start 단계)", () => {
  const file = (version) => JSON.stringify({ sha: `blob-${version}`, content: Buffer.from(`name: app\nversion: ${version}\nenv: x\n`).toString("base64") });
  const develop = (version) => ({
    "gh api repos/o/r/contents/pubspec.yaml?ref=develop": file(version),
    "gh api repos/o/r/git/ref/heads/develop": '{"object":{"sha":"HEAD1"}}',
  });
  const branchFile = (version) => ({ "gh api repos/o/r/contents/pubspec.yaml?ref=chore/pubspec-1.6.6": file(version) });
  const writes = (calls) => calls.filter((c) => /^gh (api -X|pr )/.test(c));

  it("브랜치를 만들고 파일을 고쳐 PR을 올린 뒤 자동 병합을 켠다", () => {
    const { run, calls } = fakeRun({ ...develop("1.6.5+60"), ...branchFile("1.6.5+60") });
    expect(syncPubspec(run, "o/r", "1.6.6", "62")).toEqual({ synced: true });
    const [post, put, create, merge] = writes(calls);
    expect(post).toBe("gh api -X POST repos/o/r/git/refs -f ref=refs/heads/chore/pubspec-1.6.6 -f sha=HEAD1");
    expect(put).toContain("gh api -X PUT repos/o/r/contents/pubspec.yaml -f message=chore: pubspec 버전을 1.6.6+62로 맞춤");
    expect(put).toContain("-f sha=blob-1.6.5+60 -f branch=chore/pubspec-1.6.6");
    const content = put.match(/content=(\S+)/)[1];
    expect(Buffer.from(content, "base64").toString()).toBe("name: app\nversion: 1.6.6+62\nenv: x\n");
    expect(create).toContain("gh pr create -R o/r --base develop --head chore/pubspec-1.6.6 --title chore: pubspec 버전을 1.6.6+62로 맞춤");
    expect(merge).toBe("gh pr merge chore/pubspec-1.6.6 -R o/r --auto --merge");
    expect(writes(calls)).toHaveLength(4);
  });

  it.each([
    ["빌드 번호가 비어 있으면", "", "1.6.5+60"],
    ["develop 값이 이미 같으면", "62", "1.6.6+62"],
    ["develop 버전이 더 높으면(핫픽스)", "62", "1.7.0+30"],
    ["같은 버전에 develop 빌드가 더 높으면", "62", "1.6.6+70"],
  ])("%s 브랜치도 PR도 만들지 않는다", (_name, build, current) => {
    const { run, calls } = fakeRun(develop(current));
    expect(syncPubspec(run, "o/r", "1.6.6", build)).toEqual({ synced: false });
    expect(writes(calls)).toEqual([]);
  });

  it("브랜치와 PR이 이미 있으면 재사용하고, 브랜치 내용이 이미 같으면 파일을 다시 쓰지 않는다", () => {
    const { run, calls } = fakeRun({
      ...develop("1.6.5+60"),
      ...branchFile("1.6.6+62"),
      "gh api -X POST": new Error("Reference already exists"),
      "gh pr create": new Error("a pull request for branch already exists"),
    });
    expect(syncPubspec(run, "o/r", "1.6.6", "62")).toEqual({ synced: true });
    expect(calls.some((c) => c.startsWith("gh api -X PUT"))).toBe(false);
    expect(calls.at(-1)).toBe("gh pr merge chore/pubspec-1.6.6 -R o/r --auto --merge");
  });

  it("기존 브랜치가 옛 값이면 그 브랜치의 blob sha로 덮어쓴다", () => {
    const { run, calls } = fakeRun({ ...develop("1.6.5+60"), ...branchFile("1.6.6+55"), "gh api -X POST": new Error("Reference already exists") });
    syncPubspec(run, "o/r", "1.6.6", "62");
    expect(calls.find((c) => c.startsWith("gh api -X PUT"))).toContain("-f sha=blob-1.6.6+55");
    expect(calls).toContain("gh api -X PATCH repos/o/r/git/refs/heads/chore/pubspec-1.6.6 -f sha=HEAD1 -F force=true");
  });

  it("PR 생성 외 오류는 그대로 던진다", () => {
    const { run } = fakeRun({ ...develop("1.6.5+60"), ...branchFile("1.6.5+60"), "gh pr create": new Error("boom") });
    expect(() => syncPubspec(run, "o/r", "1.6.6", "62")).toThrow("boom");
  });

  it("startRelease는 초안을 먼저 만들고, pubspec 맞춤이 실패해도 끝까지 성공한다", () => {
    const { run, calls } = fakeRun({
      "git log 1.4.0..S": "aaaaaaa1\tfeat: 기능\n",
      "gh api repos/o/r/releases --paginate": "",
      "gh api repos/o/r/contents/pubspec.yaml": new Error("HTTP 500"),
    });
    expect(() => startRelease(ctx({ run, build: "62" }))).not.toThrow();
    const draft = calls.findIndex((c) => c.startsWith("gh release create"));
    const sync = calls.findIndex((c) => c.includes("contents/pubspec.yaml"));
    expect(draft).toBeGreaterThanOrEqual(0);
    expect(sync).toBeGreaterThan(draft);
  });

  it("startRelease에 빌드 번호가 없으면 pubspec을 건드리지 않는다", () => {
    const { run, calls } = fakeRun({ "gh api repos/o/r/releases --paginate": "" });
    startRelease(ctx({ run }));
    expect(calls.some((c) => c.includes("pubspec"))).toBe(false);
  });
});
