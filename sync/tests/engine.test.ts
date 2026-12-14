import { describe, expect, it, vi } from "vitest";
import { RequestUrlParam, RequestUrlResponse } from "obsidian";
import { GitHubClient } from "../src/github/client";
import { SyncEngine } from "../src/sync/engine";
import { VaultFileAdapter } from "../src/sync/vault-scanner";
import {
  DEFAULT_SETTINGS,
  EMPTY_MANIFEST,
  PluginSettings,
} from "../src/types";
import {
  base64ToUint8,
  computeGitBlobSha,
  uint8ToBase64,
  utf8Decode,
  utf8Encode,
} from "../src/utils/hash";

vi.mock("obsidian", () => ({
  requestUrl: vi.fn(),
}));

class InMemoryAdapter implements VaultFileAdapter {
  private files = new Map<string, { bytes: Uint8Array; mtime: number }>();
  private dirs = new Set<string>([""]);

  setText(path: string, text: string, mtime = Date.now()): void {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      this.dirs.add(parts.slice(0, i).join("/"));
    }
    this.files.set(path, { bytes: utf8Encode(text), mtime });
  }

  getText(path: string): string | undefined {
    const f = this.files.get(path);
    return f ? utf8Decode(f.bytes) : undefined;
  }

  async exists(p: string): Promise<boolean> {
    return this.files.has(p) || this.dirs.has(p);
  }

  async list(folder: string): Promise<{ files: string[]; folders: string[] }> {
    const prefix = folder ? `${folder}/` : "";
    const files: string[] = [];
    const folderSet = new Set<string>();

    for (const p of this.files.keys()) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash === -1) {
        files.push(p);
      } else {
        folderSet.add(`${prefix}${rest.slice(0, slash)}`);
      }
    }
    return { files, folders: Array.from(folderSet) };
  }

  async stat(p: string) {
    const f = this.files.get(p);
    if (f) {
      return {
        type: "file" as const,
        ctime: f.mtime,
        mtime: f.mtime,
        size: f.bytes.byteLength,
      };
    }
    if (this.dirs.has(p)) {
      return { type: "folder" as const, ctime: 0, mtime: 0, size: 0 };
    }
    return null;
  }

  async readBinary(p: string): Promise<ArrayBuffer> {
    const f = this.files.get(p);
    if (!f) throw new Error(`ENOENT: ${p}`);
    return f.bytes.buffer.slice(
      f.bytes.byteOffset,
      f.bytes.byteOffset + f.bytes.byteLength
    ) as ArrayBuffer;
  }

  async writeBinary(p: string, data: ArrayBuffer): Promise<void> {
    this.files.set(p, { bytes: new Uint8Array(data), mtime: Date.now() });
  }

  async remove(p: string): Promise<void> {
    this.files.delete(p);
  }

  async mkdir(p: string): Promise<void> {
    this.dirs.add(p);
  }
}

describe("SyncEngine end-to-end", () => {
  it("syncs notes and .obsidian plugins/settings while excluding workspace.json", async () => {
    const adapter = new InMemoryAdapter();
    adapter.setText("Notes/Welcome.md", "# Welcome\nLocal note");
    adapter.setText(
      ".obsidian/community-plugins.json",
      JSON.stringify(["templater-obsidian"])
    );
    adapter.setText(".obsidian/workspace.json", '{"shouldNotSync":true}');

    const remoteBlobs = new Map<string, Uint8Array>();
    const remoteNoteBytes = utf8Encode("# Remote Only\nFrom Android");
    const remoteNoteSha = await computeGitBlobSha(remoteNoteBytes);
    remoteBlobs.set(remoteNoteSha, remoteNoteBytes);

    const remoteTree: Array<{ path: string; sha: string; type: "blob" }> = [
      { path: "Notes/AndroidNote.md", sha: remoteNoteSha, type: "blob" },
    ];
    let headCommit = "commit-1";
    let headTree = "tree-1";
    let seq = 1;

    const mockReq = async (
      param: RequestUrlParam
    ): Promise<RequestUrlResponse> => {
      const url = param.url.replace("https://api.github.com", "");
      const method = param.method ?? "GET";
      const body = param.body ? JSON.parse(param.body as string) : undefined;

      const jsonRes = (status: number, data: unknown): RequestUrlResponse => ({
        status,
        headers: {},
        text: JSON.stringify(data),
        json: data,
        arrayBuffer: new ArrayBuffer(0),
      });

      if (method === "GET" && url.includes("/git/ref/heads/")) {
        return jsonRes(200, { object: { sha: headCommit } });
      }
      if (method === "GET" && url.includes(`/git/commits/${headCommit}`)) {
        return jsonRes(200, { sha: headCommit, tree: { sha: headTree } });
      }
      if (method === "GET" && url.includes(`/git/trees/${headTree}`)) {
        return jsonRes(200, { tree: remoteTree, truncated: false });
      }
      if (method === "GET" && url.includes("/git/blobs/")) {
        const sha = url.split("/git/blobs/")[1];
        const bytes = remoteBlobs.get(sha)!;
        return jsonRes(200, {
          content: uint8ToBase64(bytes),
          encoding: "base64",
        });
      }
      if (method === "POST" && url.endsWith("/git/blobs")) {
        const bytes = base64ToUint8(body.content);
        const sha = await computeGitBlobSha(bytes);
        remoteBlobs.set(sha, bytes);
        return jsonRes(201, { sha });
      }
      if (method === "POST" && url.endsWith("/git/trees")) {
        for (const entry of body.tree) {
          if (entry.sha === null) {
            const idx = remoteTree.findIndex((t) => t.path === entry.path);
            if (idx !== -1) remoteTree.splice(idx, 1);
          } else {
            const idx = remoteTree.findIndex((t) => t.path === entry.path);
            const item = { path: entry.path, sha: entry.sha, type: "blob" as const };
            if (idx !== -1) remoteTree[idx] = item;
            else remoteTree.push(item);
          }
        }
        headTree = `tree-${++seq}`;
        return jsonRes(201, { sha: headTree });
      }
      if (method === "POST" && url.endsWith("/git/commits")) {
        headCommit = `commit-${++seq}`;
        return jsonRes(201, { sha: headCommit });
      }
      if (method === "PATCH" && url.includes("/git/refs/heads/")) {
        return jsonRes(200, { object: { sha: body.sha } });
      }
      throw new Error(`Unhandled mock request: ${method} ${url}`);
    };

    const client = new GitHubClient(() => "ghp_test_token", mockReq);
    const engine = new SyncEngine(adapter, client, {
      resolveConflict: async () => "both",
    });

    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      tokenSecretName: "github-token",
      repo: "alice/vault",
      branch: "main",
      deviceName: "Desktop",
    };

    const { summary, updatedManifest } = await engine.runSync(
      settings,
      EMPTY_MANIFEST,
      "bidirectional"
    );

    expect(summary.pulled).toBe(1);
    expect(summary.pushed).toBe(2);
    expect(adapter.getText("Notes/AndroidNote.md")).toBe(
      "# Remote Only\nFrom Android"
    );

    const remotePaths = remoteTree.map((t) => t.path).sort();
    expect(remotePaths).toEqual([
      ".obsidian/community-plugins.json",
      "Notes/AndroidNote.md",
      "Notes/Welcome.md",
    ]);
    expect(remotePaths).not.toContain(".obsidian/workspace.json");
    expect(updatedManifest.lastRemoteCommitSha).toBe(headCommit);
  });
});
