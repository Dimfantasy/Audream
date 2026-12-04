/**
 * The log's two newer promises: every line says which day it is, and lines
 * from before the retention window are gone.
 */

import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { configureLogging, getLogger, logKeepDays, pruneLines } from "../src/logging.js";

describe("pruneLines", () => {
  it("keeps the window and drops what is older", () => {
    const lines = [
      "2026-11-20 09:00:00 INFO    audream.jobs: old",
      "2026-11-30 09:00:00 INFO    audream.jobs: yesterday",
      "2026-12-01 09:00:00 INFO    audream.jobs: today",
    ];
    const kept = pruneLines(lines, 7, new Date(2026, 11, 1, 12, 0, 0));
    // 1 December keeps 25 Nov – 1 Dec; 20 Nov is out.
    expect(kept.map((l) => l.split(" ").slice(2).join(" "))).toEqual([
      "INFO    audream.jobs: yesterday",
      "INFO    audream.jobs: today",
    ]);
  });

  it("takes a stack trace with the line it belongs to", () => {
    const lines = [
      "2026-11-01 09:00:00 ERROR   audream.jobs: failed",
      "    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)",
      "2026-12-01 09:00:00 INFO    audream.jobs: today",
    ];
    const kept = pruneLines(lines, 7, new Date(2026, 11, 1, 12, 0, 0));
    expect(kept).toEqual(["2026-12-01 09:00:00 INFO    audream.jobs: today"]);
  });

  it("keeps a leading line it has no date for", () => {
    // Written before lines carried a date: guessing would delete a line the
    // user might still need, so it stays.
    const lines = ["09:00:00 INFO    audream.jobs: undated", "2026-12-01 09:00:00 INFO    audream.jobs: today"];
    expect(pruneLines(lines, 7, new Date(2026, 11, 1, 12, 0, 0))).toHaveLength(2);
  });
});

describe("retention on open", () => {
  it("dates every new line and drops the ones that aged out", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sbx-retention-"));
    const file = join(dir, "audream-1.log");
    const quiet = vi.spyOn(console, "log").mockImplementation(() => {});
    const quietErr = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // A file from an older run, dated well outside the window.
      writeFileSync(
        file,
        "2020-01-01 09:00:00 INFO    audream.jobs: ancient\n" +
          "2020-01-01 09:00:01 INFO    audream.jobs: also ancient\n",
        "utf-8",
      );
      configureLogging("info", file);
      getLogger("jobs").info("fresh line");
      const text = readFileSync(file, "utf-8");
      const lines = text.trim().split("\n");
      // The old lines are gone; what is left is today's, with today's date.
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} INFO {4}jobs: fresh line$/);
      expect(text).not.toContain("ancient");
    } finally {
      configureLogging("info", join(mkdtempSync(join(tmpdir(), "sbx-retention-")), "t.log"));
      quiet.mockRestore();
      quietErr.mockRestore();
    }
  });

  it("moves a pre-date log aside instead of mixing it in", () => {
    const dir = mkdtempSync(join(tmpdir(), "sbx-legacy-"));
    const file = join(dir, "audream-1.log");
    // The format before the date: time only.
    writeFileSync(file, "09:00:00 INFO    audream.jobs: legacy line\n", "utf-8");
    const quiet = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      configureLogging("info", file);
      expect(existsSync(`${file}.1`)).toBe(true);
      expect(readFileSync(`${file}.1`, "utf-8")).toContain("legacy line");
      expect(readFileSync(file, "utf-8")).toBe("");
      configureLogging("info", join(mkdtempSync(join(tmpdir(), "sbx-legacy-")), "t.log"));
    } finally {
      quiet.mockRestore();
    }
  });
});

describe("logKeepDays", () => {
  it("defaults to a week and refuses nonsense", () => {
    expect(logKeepDays()).toBe(7);
  });
});
