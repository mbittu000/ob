import { describe, expect, it } from "vitest";
import { threeWayMerge } from "../src/sync/merge";

describe("threeWayMerge", () => {
  it("auto-merges non-overlapping edits from two devices cleanly", () => {
    const base = ["# Title", "", "Line A", "Line B", "Line C", "Line D"].join(
      "\n"
    );
    const local = [
      "# Title (PC)",
      "",
      "Line A",
      "Line B",
      "Line C",
      "Line D",
    ].join("\n");
    const remote = [
      "# Title",
      "",
      "Line A",
      "Line B",
      "Line C",
      "Line D (Android)",
    ].join("\n");

    const res = threeWayMerge(base, local, remote, "Desktop", "Android");
    expect(res.hasConflict).toBe(false);
    expect(res.mergedText).toBe(
      ["# Title (PC)", "", "Line A", "Line B", "Line C", "Line D (Android)"].join(
        "\n"
      )
    );
  });

  it("emits conflict markers when both devices edit the same line differently", () => {
    const base = "Line 1\nShared Line\nLine 3";
    const local = "Line 1\nLocal Edit\nLine 3";
    const remote = "Line 1\nRemote Edit\nLine 3";

    const res = threeWayMerge(base, local, remote, "PC", "GitHub");
    expect(res.hasConflict).toBe(true);
    expect(res.mergedText).toContain("<<<<<<< PC");
    expect(res.mergedText).toContain("Local Edit");
    expect(res.mergedText).toContain("=======");
    expect(res.mergedText).toContain("Remote Edit");
    expect(res.mergedText).toContain(">>>>>>> GitHub");
  });

  it("returns cleanly without conflict when both sides made identical edits", () => {
    const base = "A\nB";
    const local = "A\nB2";
    const remote = "A\nB2";
    const res = threeWayMerge(base, local, remote);
    expect(res.hasConflict).toBe(false);
    expect(res.mergedText).toBe("A\nB2");
  });

  it("ignores CRLF vs LF differences without flagging a conflict", () => {
    const base = "Line 1\nLine 2";
    const local = "Line 1\r\nLine 2";
    const remote = "Line 1\nLine 2";
    const res = threeWayMerge(base, local, remote);
    expect(res.hasConflict).toBe(false);
    expect(res.mergedText).toBe("Line 1\nLine 2");
  });

  it("only marks differing middle lines when merging without a common base", () => {
    const local = "Header\nLocal middle\nFooter";
    const remote = "Header\nRemote middle\nFooter";
    const res = threeWayMerge("", local, remote, "PC", "Android");
    expect(res.hasConflict).toBe(true);
    expect(res.mergedText).toBe(
      [
        "Header",
        "<<<<<<< PC",
        "Local middle",
        "=======",
        "Remote middle",
        ">>>>>>> Android",
        "Footer",
      ].join("\n")
    );
  });
});
