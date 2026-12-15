import { describe, expect, it } from "vitest";
import { tryMergeJson } from "../src/sync/json-merge";

describe("tryMergeJson", () => {
  it("merges community-plugins.json string arrays as a deduplicated union", () => {
    const local = JSON.stringify(["dataview", "templater-obsidian"]);
    const remote = JSON.stringify(["dataview", "obsidian-git", "kanban"]);

    const res = tryMergeJson("", local, remote);
    expect(res.handled).toBe(true);
    expect(res.hasConflict).toBe(false);
    expect(JSON.parse(res.mergedText)).toEqual([
      "dataview",
      "templater-obsidian",
      "obsidian-git",
      "kanban",
    ]);
  });

  it("merges non-overlapping JSON object keys cleanly", () => {
    const base = JSON.stringify({ theme: "dark", fontSize: 16 });
    const local = JSON.stringify({ theme: "dark", fontSize: 18 });
    const remote = JSON.stringify({ theme: "light", fontSize: 16 });

    const res = tryMergeJson(base, local, remote);
    expect(res.handled).toBe(true);
    expect(res.hasConflict).toBe(false);
    expect(JSON.parse(res.mergedText)).toEqual({
      theme: "light",
      fontSize: 18,
    });
  });

  it("flags a conflict when both devices changed the same JSON key differently", () => {
    const base = JSON.stringify({ dateFormat: "YYYY-MM-DD" });
    const local = JSON.stringify({ dateFormat: "DD-MM-YYYY" });
    const remote = JSON.stringify({ dateFormat: "MM/DD/YYYY" });

    const res = tryMergeJson(base, local, remote);
    expect(res.handled).toBe(true);
    expect(res.hasConflict).toBe(true);
  });

  it("recursively merges non-overlapping nested JSON object keys", () => {
    const base = JSON.stringify({
      settings: { fontSize: 16, spellcheck: true, nested: { a: 1, b: 2 } },
    });
    const local = JSON.stringify({
      settings: { fontSize: 18, spellcheck: true, nested: { a: 10, b: 2 } },
    });
    const remote = JSON.stringify({
      settings: { fontSize: 16, spellcheck: false, nested: { a: 1, b: 20 } },
    });

    const res = tryMergeJson(base, local, remote);
    expect(res.handled).toBe(true);
    expect(res.hasConflict).toBe(false);
    expect(JSON.parse(res.mergedText)).toEqual({
      settings: { fontSize: 18, spellcheck: false, nested: { a: 10, b: 20 } },
    });
  });
});
