import { describe, expect, it } from "vitest";

import { changelogAssetUrls, fetchReleaseChangelog } from "../src/remoteChangelog.js";

/** A `fetch` that answers from a URL → body map and records what was asked. */
function fakeFetch(files: Record<string, string>, asked: string[] = []) {
  return (async (url: string) => {
    asked.push(url);
    const body = files[url];
    return new Response(body ?? "", { status: body === undefined ? 404 : 200 });
  }) as unknown as typeof fetch;
}

const base = "https://github.com/acme/audream/releases/latest/download";

const ENGLISH = [
  "## [1.1.0] - 2026-02-02",
  "",
  "- **New thing.** It happened.",
  "",
  "## [1.0.0] - 2026-01-01",
  "",
  "- **First thing.** It started.",
].join("\n");

const CHINESE = [
  "## [1.1.0] - 2026-02-02",
  "",
  "- **新东西。** 它发生了。",
  "",
  "## [1.0.0] - 2026-01-01",
  "",
  "- **第一件事。** 它开始了。",
].join("\n");

describe("changelogAssetUrls", () => {
  it("puts each mirror in front of the GitHub url, in the order given", () => {
    expect(changelogAssetUrls("acme/audream", ["https://ghfast.top/", ""], "CHANGELOG.md")).toEqual([
      `https://ghfast.top/${base}/CHANGELOG.md`,
      `${base}/CHANGELOG.md`,
    ]);
  });
});

describe("fetchReleaseChangelog", () => {
  it("reads both files, pairs them, and keeps the versions in order", async () => {
    const entries = await fetchReleaseChangelog({
      repo: "acme/audream",
      prefixes: [""],
      fetch: fakeFetch({ [`${base}/CHANGELOG.md`]: ENGLISH, [`${base}/CHANGELOG.zh.md`]: CHINESE }),
    });
    expect(entries?.map((entry) => entry.version)).toEqual(["1.1.0", "1.0.0"]);
    expect(entries?.[0]?.notes_zh).toEqual(["**新东西。** 它发生了。"]);
  });

  it("falls back through the mirrors until one answers", async () => {
    const asked: string[] = [];
    const entries = await fetchReleaseChangelog({
      repo: "acme/audream",
      prefixes: ["https://ghfast.top/", ""],
      fetch: fakeFetch({ [`${base}/CHANGELOG.md`]: ENGLISH }, asked),
    });
    expect(entries).not.toBeNull();
    expect(asked).toContain(`https://ghfast.top/${base}/CHANGELOG.md`);
    expect(asked).toContain(`${base}/CHANGELOG.md`);
  });

  it("shows the English when the release carries no Chinese file", async () => {
    const entries = await fetchReleaseChangelog({
      repo: "acme/audream",
      prefixes: [""],
      fetch: fakeFetch({ [`${base}/CHANGELOG.md`]: ENGLISH }),
    });
    expect(entries).toHaveLength(2);
    expect(entries?.[0]?.notes_zh).toBeUndefined();
  });

  it("answers null when no mirror has the English file", async () => {
    const entries = await fetchReleaseChangelog({
      repo: "acme/audream",
      prefixes: [""],
      fetch: fakeFetch({}),
    });
    expect(entries).toBeNull();
  });
});
