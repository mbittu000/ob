import { describe, expect, it } from "vitest";
import { planSync } from "../src/sync/planner";
import { LocalFileEntry, RemoteTreeEntry, SyncManifest } from "../src/types";
import { IgnoreMatcher } from "../src/utils/ignore";

describe("planSync", () => {
  const ignore = new IgnoreMatcher([], true);

  it("plans pulls, pushes, deletes, merges, and binary conflicts accurately", () => {
    const manifest: SyncManifest = {
      lastRemoteCommitSha: "c1",
      lastSyncTime: 1000,
      files: {
        "unchanged.md": { gitSha: "s1", mtime: 1, size: 10 },
        "remote-edited.md": { gitSha: "s2", mtime: 1, size: 10 },
        "local-edited.md": { gitSha: "s3", mtime: 1, size: 10 },
        "both-edited.md": { gitSha: "s4", mtime: 1, size: 10 },
        "both-edited.png": { gitSha: "s5", mtime: 1, size: 10 },
        "deleted-local.md": { gitSha: "s6", mtime: 1, size: 10 },
        "deleted-remote.md": { gitSha: "s7", mtime: 1, size: 10 },
      },
    };

    const local = new Map<string, LocalFileEntry>([
      ["unchanged.md", { path: "unchanged.md", gitSha: "s1", mtime: 1, size: 10 }],
      ["remote-edited.md", { path: "remote-edited.md", gitSha: "s2", mtime: 1, size: 10 }],
      ["local-edited.md", { path: "local-edited.md", gitSha: "s3-new", mtime: 2, size: 12 }],
      ["both-edited.md", { path: "both-edited.md", gitSha: "s4-loc", mtime: 2, size: 12 }],
      ["both-edited.png", { path: "both-edited.png", gitSha: "s5-loc", mtime: 2, size: 12 }],
      ["deleted-remote.md", { path: "deleted-remote.md", gitSha: "s7", mtime: 1, size: 10 }],
      ["new-local.md", { path: "new-local.md", gitSha: "s8", mtime: 2, size: 15 }],
    ]);

    const remote = new Map<string, RemoteTreeEntry>([
      ["unchanged.md", { path: "unchanged.md", sha: "s1", type: "blob" }],
      ["remote-edited.md", { path: "remote-edited.md", sha: "s2-new", type: "blob" }],
      ["local-edited.md", { path: "local-edited.md", sha: "s3", type: "blob" }],
      ["both-edited.md", { path: "both-edited.md", sha: "s4-rem", type: "blob" }],
      ["both-edited.png", { path: "both-edited.png", sha: "s5-rem", type: "blob" }],
      ["deleted-local.md", { path: "deleted-local.md", sha: "s6", type: "blob" }],
      ["new-remote.md", { path: "new-remote.md", sha: "s9", type: "blob" }],
    ]);

    const actions = planSync(manifest, local, remote, ignore, "bidirectional", {
      deleteLocalOnRemoteDelete: true,
    });
    const byPath = Object.fromEntries(actions.map((a) => [a.path, a.type]));

    expect(byPath["unchanged.md"]).toBeUndefined();
    expect(byPath["remote-edited.md"]).toBe("pull");
    expect(byPath["local-edited.md"]).toBe("push");
    expect(byPath["both-edited.md"]).toBe("merge");
    expect(byPath["both-edited.png"]).toBe("conflict");
    expect(byPath["deleted-local.md"]).toBe("delete_remote");
    expect(byPath["deleted-remote.md"]).toBe("delete_local");
    expect(byPath["new-local.md"]).toBe("push");
    expect(byPath["new-remote.md"]).toBe("pull");
  });

  it("respects pull_only and force_pull modes", () => {
    const manifest: SyncManifest = {
      lastRemoteCommitSha: null,
      lastSyncTime: null,
      files: {},
    };
    const local = new Map<string, LocalFileEntry>([
      ["local-only.md", { path: "local-only.md", gitSha: "a1", mtime: 1, size: 5 }],
    ]);
    const remote = new Map<string, RemoteTreeEntry>([
      ["remote-only.md", { path: "remote-only.md", sha: "b1", type: "blob" }],
    ]);

    const pullOnly = planSync(manifest, local, remote, ignore, "pull_only");
    expect(pullOnly.map((a) => `${a.type}:${a.path}`)).toEqual([
      "pull:remote-only.md",
    ]);

    const forcePull = planSync(manifest, local, remote, ignore, "force_pull");
    expect(forcePull.map((a) => `${a.type}:${a.path}`)).toEqual([
      "delete_local:local-only.md",
      "pull:remote-only.md",
    ]);
  });

  it("never overwrites or deletes local changes by default on first sync or remote delete", () => {
    const manifest: SyncManifest = {
      lastRemoteCommitSha: "c1",
      lastSyncTime: 1000,
      files: {
        "deleted-remote.md": { gitSha: "s1", mtime: 1, size: 10 },
      },
    };
    const local = new Map<string, LocalFileEntry>([
      ["deleted-remote.md", { path: "deleted-remote.md", gitSha: "s1", mtime: 1, size: 10 }],
      ["both-new.md", { path: "both-new.md", gitSha: "loc1", mtime: 2, size: 10 }],
    ]);
    const remote = new Map<string, RemoteTreeEntry>([
      ["both-new.md", { path: "both-new.md", sha: "rem1", type: "blob" }],
    ]);

    const bidir = planSync(manifest, local, remote, ignore, "bidirectional");
    expect(bidir.map((a) => `${a.type}:${a.path}`)).toEqual(["merge:both-new.md"]);

    const pullOnly = planSync(manifest, local, remote, ignore, "pull_only");
    expect(pullOnly.map((a) => `${a.type}:${a.path}`)).toEqual(["merge:both-new.md"]);
  });
});
