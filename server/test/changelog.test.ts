import { describe, expect, it } from "vitest";

import { mergeChangelog, pairChangelogs, parseChangelog } from "../src/changelog.js";

describe("parseChangelog", () => {
  it("reads versions newest first, with their dates", () => {
    const entries = parseChangelog(
      [
        "# Changelog",
        "",
        "## [Unreleased]",
        "",
        "### Added",
        "- **Not shipped yet.** Still in the tree.",
        "",
        "## [1.2.0] - 2026-12-05",
        "",
        "### Added",
        "- **A thing.** It does the thing.",
        "",
        "## [1.1.0] - 2026-12-01",
        "",
        "### Fixed",
        "- **Another thing.** It stopped breaking.",
      ].join("\n"),
    );
    expect(entries.map((entry) => entry.version)).toEqual(["1.2.0", "1.1.0"]);
    expect(entries[0]?.date).toBe("2026-12-05");
    expect(entries[1]?.notes).toEqual(["**Another thing.** It stopped breaking."]);
  });

  it("drops the unreleased section: it has no version to show", () => {
    const entries = parseChangelog(
      [
        "## [Unreleased]",
        "- **Wip.** Nothing yet.",
        "",
        "## [0.1.0]",
        "- **Shipped.** The first one.",
      ].join("\n"),
    );
    expect(entries.map((entry) => entry.version)).toEqual(["0.1.0"]);
    expect(entries[0]?.date).toBeNull();
  });

  it("folds a wrapped bullet into one note and keeps sub-headings out of them", () => {
    const entries = parseChangelog(
      [
        "## [0.2.0] - 2026-01-02",
        "### Changed",
        "- **A long one.** The first line,",
        "  and the rest of it on the next.",
        "### Fixed",
        "- **Short.** Done.",
      ].join("\n"),
    );
    expect(entries[0]?.notes).toEqual([
      "**A long one.** The first line, and the rest of it on the next.",
      "**Short.** Done.",
    ]);
  });

  it("keeps a version that has notes but no date", () => {
    const entries = parseChangelog("## [0.9]\n- **Only note.** Text.");
    expect(entries).toEqual([{ version: "0.9", date: null, notes: ["**Only note.** Text."] }]);
  });
});

describe("pairChangelogs", () => {
  const english = [
    { version: "2.0.0", date: "2026-02-01", notes: ["**One.** English.", "**Two.** English."] },
    { version: "1.0.0", date: "2026-01-01", notes: ["**Three.** English."] },
  ];

  it("hangs the Chinese notes on the version they belong to", () => {
    const [two, one] = pairChangelogs(
      english,
      [
        { version: "2.0.0", date: "2026-02-01", notes: ["**一。** 中文。", "**二。** 中文。"] },
        { version: "1.0.0", date: "2026-01-01", notes: ["**三。** 中文。"] },
      ],
    );
    expect(two?.notes_zh).toEqual(["**一。** 中文。", "**二。** 中文。"]);
    expect(one?.notes_zh).toEqual(["**三。** 中文。"]);
  });

  it("leaves a version alone when the two files disagree on how many bullets it has", () => {
    // One bullet missing would label every following paragraph with the one
    // before it, so the whole version stays English instead.
    const [entry] = pairChangelogs(english, [
      { version: "2.0.0", date: null, notes: ["**一。** 中文。"] },
    ]);
    expect(entry?.notes_zh).toBeUndefined();
  });

  it("leaves a version the Chinese file does not cover alone", () => {
    const [, old] = pairChangelogs(english, []);
    expect(old?.notes_zh).toBeUndefined();
  });
});

describe("mergeChangelog", () => {
  const bundled = [
    { version: "1.1.0", date: "2026-01-01", notes: ["**Bundled.** Text."], notes_zh: ["**打包。** 文本。"] },
    { version: "1.0.0", date: "2025-12-01", notes: ["**Old.** Text."] },
  ];

  it("returns the bundled list when nothing was fetched", () => {
    expect(mergeChangelog(bundled, null)).toBe(bundled);
    expect(mergeChangelog(bundled, [])).toBe(bundled);
  });

  it("adds a version the build has never heard of, above the rest", () => {
    const merged = mergeChangelog(bundled, [
      { version: "1.2.0", date: "2026-02-01", notes: ["**New.** Text."] },
    ]);
    expect(merged.map((entry) => entry.version)).toEqual(["1.2.0", "1.1.0", "1.0.0"]);
  });

  it("lets a fetched note correct the one in the build, and keeps the Chinese", () => {
    const merged = mergeChangelog(bundled, [
      { version: "1.1.0", date: "2026-01-01", notes: ["**Corrected.** Text."] },
    ]);
    expect(merged[0]?.notes).toEqual(["**Corrected.** Text."]);
    expect(merged[0]?.notes_zh).toEqual(["**打包。** 文本。"]);
  });

  it("orders by number, not by string: 1.10.0 above 1.9.0", () => {
    const merged = mergeChangelog(
      [{ version: "1.9.0", date: null, notes: ["**Nine.**"] }],
      [{ version: "1.10.0", date: null, notes: ["**Ten.**"] }],
    );
    expect(merged.map((entry) => entry.version)).toEqual(["1.10.0", "1.9.0"]);
  });
});
