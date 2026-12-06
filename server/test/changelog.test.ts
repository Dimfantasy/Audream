import { describe, expect, it } from "vitest";

import { parseChangelog } from "../src/changelog.js";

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
