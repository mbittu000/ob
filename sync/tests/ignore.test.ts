import { describe, expect, it } from "vitest";
import { IgnoreMatcher } from "../src/utils/ignore";

describe("IgnoreMatcher", () => {
  it("excludes workspace layouts and git internals by default while keeping plugins/themes", () => {
    const matcher = new IgnoreMatcher([], true);
    expect(matcher.isIgnored(".obsidian/workspace.json")).toBe(true);
    expect(matcher.isIgnored(".obsidian/workspace-mobile.json")).toBe(true);
    expect(matcher.isIgnored(".obsidian/workspaces.json")).toBe(true);
    expect(matcher.isIgnored(".obsidian/appearance.json")).toBe(true);
    expect(matcher.isIgnored(".obsidian/cache/file.json")).toBe(true);
    expect(matcher.isIgnored(".obsidian/plugins/onsync/data.json")).toBe(true);
    expect(matcher.isIgnored(".obsidian/plugins/onsync/sync-state.json")).toBe(true);
    expect(matcher.isIgnored(".obsidian/plugins/onsync/main.js")).toBe(false);
    expect(matcher.isIgnored(".obsidian/plugins/onsync/manifest.json")).toBe(false);
    expect(matcher.isIgnored(".obsidian/plugins/onsync/styles.css")).toBe(false);
    expect(matcher.isIgnored(".git/HEAD")).toBe(true);
    expect(matcher.isIgnored(".DS_Store")).toBe(true);

    expect(matcher.isIgnored(".obsidian/community-plugins.json")).toBe(false);
    expect(matcher.isIgnored(".obsidian/plugins/templater/main.js")).toBe(false);
    expect(matcher.isIgnored(".obsidian/snippets/custom.css")).toBe(false);
    expect(matcher.isIgnored("Notes/Hello.md")).toBe(false);
  });

  it("excludes all of .obsidian when syncObsidianConfig is false", () => {
    const matcher = new IgnoreMatcher([], false);
    expect(matcher.isIgnored(".obsidian/community-plugins.json")).toBe(true);
    expect(matcher.isIgnored("Notes/Hello.md")).toBe(false);
  });

  it("supports custom .syncignore patterns and negation", () => {
    const matcher = IgnoreMatcher.fromSyncIgnoreText(
      [
        "# ignore temp files and private folder",
        "*.tmp",
        "Private/",
        "!Private/shared.md",
      ].join("\n"),
      true
    );

    expect(matcher.isIgnored("draft.tmp")).toBe(true);
    expect(matcher.isIgnored("Notes/draft.tmp")).toBe(true);
    expect(matcher.isIgnored("Private/secret.md")).toBe(true);
    expect(matcher.isIgnored("Private/shared.md")).toBe(false);
  });

  it("ignores local conflict copy files so they are never pushed or resurrected", () => {
    const matcher = new IgnoreMatcher([], true);
    expect(
      matcher.isIgnored("Note (conflict remote 2026-12-15T12-00-00).md")
    ).toBe(true);
    expect(
      matcher.isIgnored("Folder/Sub/Note (conflict remote 2026-12-15T12-00-00).md")
    ).toBe(true);
    expect(
      matcher.isIgnored("NoExt (conflict remote 2026-12-15T12-00-00)")
    ).toBe(true);
    expect(matcher.isIgnored("Notes/Conflict resolution guide.md")).toBe(false);
  });
});
