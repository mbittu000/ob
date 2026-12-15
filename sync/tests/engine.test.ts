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

  it("keeps conflict copies local-only and never resurrects deleted conflict or normal files", async () => {
    const adapter = new InMemoryAdapter();
    adapter.setText("Notes/Shared.md", "Base\nLocal edit");

    const remoteBlobs = new Map<string, Uint8Array>();
    const baseBytes = utf8Encode("Base\nOriginal");
    const baseSha = await computeGitBlobSha(baseBytes);
    remoteBlobs.set(baseSha, baseBytes);

    const remoteEditBytes = utf8Encode("Base\nRemote edit");
    const remoteEditSha = await computeGitBlobSha(remoteEditBytes);
    remoteBlobs.set(remoteEditSha, remoteEditBytes);

    const extraBytes = utf8Encode("To be deleted");
    const extraSha = await computeGitBlobSha(extraBytes);
    remoteBlobs.set(extraSha, extraBytes);

    const remoteTree: Array<{ path: string; sha: string; type: "blob" }> = [
      { path: "Notes/Shared.md", sha: remoteEditSha, type: "blob" },
      { path: "Notes/DeleteMe.md", sha: extraSha, type: "blob" },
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

    const initialManifest = {
      lastRemoteCommitSha: "commit-0",
      lastSyncTime: 1000,
      files: {
        "Notes/Shared.md": { gitSha: baseSha, mtime: 1, size: baseBytes.byteLength },
      },
    };

    // 1. Sync creates local conflict copy and pulls Notes/DeleteMe.md
    const first = await engine.runSync(settings, initialManifest, "bidirectional");
    expect(first.summary.conflictsResolved).toBe(1);
    expect(first.summary.pulled).toBe(1);

    // Conflict copy exists locally, NOT on GitHub
    const listed = await adapter.list("Notes");
    const conflictFile = listed.files.find((f) => f.includes("(conflict "));
    expect(conflictFile).toBeDefined();
    expect(remoteTree.some((t) => t.path.includes("(conflict "))).toBe(false);

    // 2. Delete both the conflict copy and Notes/DeleteMe.md, then resync
    await adapter.remove(conflictFile!);
    await adapter.remove("Notes/DeleteMe.md");

    const second = await engine.runSync(
      settings,
      first.updatedManifest,
      "bidirectional"
    );
    expect(second.summary.deletedRemote).toBe(1);
    expect(await adapter.exists(conflictFile!)).toBe(false);
    expect(await adapter.exists("Notes/DeleteMe.md")).toBe(false);
    expect(remoteTree.map((t) => t.path)).toEqual(["Notes/Shared.md"]);

    // 3. Resync again -> deleted files must not come back
    const third = await engine.runSync(
      settings,
      second.updatedManifest,
      "bidirectional"
    );
    expect(third.summary.pulled).toBe(0);
    expect(await adapter.exists(conflictFile!)).toBe(false);
    expect(await adapter.exists("Notes/DeleteMe.md")).toBe(false);
  });

  it("auto-updates plugins and onsync itself to newer version with 0 conflicts", async () => {
    const adapter = new InMemoryAdapter();
    adapter.setText(
      ".obsidian/plugins/onsync/manifest.json",
      JSON.stringify({ id: "onsync", version: "1.0.1" })
    );
    adapter.setText(".obsidian/plugins/onsync/main.js", "console.log('1.0.1');");
    adapter.setText(
      ".obsidian/plugins/templater/manifest.json",
      JSON.stringify({ id: "templater", version: "2.0.0" })
    );
    adapter.setText(".obsidian/plugins/templater/main.js", "console.log('2.0.0');");

    const remoteBlobs = new Map<string, Uint8Array>();
    const addRemote = async (path: string, content: string) => {
      const bytes = utf8Encode(content);
      const sha = await computeGitBlobSha(bytes);
      remoteBlobs.set(sha, bytes);
      return { path, sha, type: "blob" as const };
    };

    const remoteTree = [
      await addRemote(
        ".obsidian/plugins/onsync/manifest.json",
        JSON.stringify({ id: "onsync", version: "1.0.2" })
      ),
      await addRemote(
        ".obsidian/plugins/onsync/main.js",
        "console.log('1.0.2');"
      ),
      await addRemote(
        ".obsidian/plugins/templater/manifest.json",
        JSON.stringify({ id: "templater", version: "2.1.0" })
      ),
      await addRemote(
        ".obsidian/plugins/templater/main.js",
        "console.log('2.1.0');"
      ),
    ];

    const headCommit = "commit-1";
    const headTree = "tree-1";

    const mockReq = async (
      param: RequestUrlParam
    ): Promise<RequestUrlResponse> => {
      const url = param.url.replace("https://api.github.com", "");
      const method = param.method ?? "GET";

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
      throw new Error(`Unhandled mock request: ${method} ${url}`);
    };

    const resolveConflict = vi.fn(async () => "both" as const);
    const client = new GitHubClient(() => "ghp_test_token", mockReq);
    const engine = new SyncEngine(adapter, client, { resolveConflict });

    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      tokenSecretName: "github-token",
      repo: "alice/vault",
      branch: "main",
      deviceName: "Android",
    };

    const { summary } = await engine.runSync(
      settings,
      EMPTY_MANIFEST,
      "bidirectional"
    );

    expect(resolveConflict).not.toHaveBeenCalled();
    expect(summary.conflictsResolved).toBe(0);
    expect(summary.pulled).toBe(4);
    expect(summary.pluginCodeChanged).toBe(true);
    expect(summary.updatedPluginIds).toEqual(["onsync", "templater"]);
    expect(adapter.getText(".obsidian/plugins/onsync/main.js")).toBe(
      "console.log('1.0.2');"
    );
    expect(adapter.getText(".obsidian/plugins/templater/main.js")).toBe(
      "console.log('2.1.0');"
    );
  });

  it("does not overwrite a file if the user typed in it while a pull was downloading", async () => {
    const adapter = new InMemoryAdapter();
    adapter.setText("Notes/Live.md", "Initial");

    const remoteBlobs = new Map<string, Uint8Array>();
    const baseBytes = utf8Encode("Initial");
    const baseSha = await computeGitBlobSha(baseBytes);
    remoteBlobs.set(baseSha, baseBytes);

    const remoteBytes = utf8Encode("Remote version");
    const remoteSha = await computeGitBlobSha(remoteBytes);
    remoteBlobs.set(remoteSha, remoteBytes);

    const remoteTree = [
      { path: "Notes/Live.md", sha: remoteSha, type: "blob" as const },
    ];

    const mockReq = async (
      param: RequestUrlParam
    ): Promise<RequestUrlResponse> => {
      const url = param.url.replace("https://api.github.com", "");
      const method = param.method ?? "GET";
      const jsonRes = (status: number, data: unknown): RequestUrlResponse => ({
        status,
        headers: {},
        text: JSON.stringify(data),
        json: data,
        arrayBuffer: new ArrayBuffer(0),
      });

      if (method === "GET" && url.includes("/git/ref/heads/")) {
        return jsonRes(200, { object: { sha: "commit-1" } });
      }
      if (method === "GET" && url.includes("/git/commits/commit-1")) {
        return jsonRes(200, { sha: "commit-1", tree: { sha: "tree-1" } });
      }
      if (method === "GET" && url.includes("/git/trees/tree-1")) {
        return jsonRes(200, { tree: remoteTree, truncated: false });
      }
      if (method === "GET" && url.includes("/git/blobs/")) {
        // Simulate user typing while blob is downloading
        adapter.setText("Notes/Live.md", "Initial\nUser just typed this!");
        const sha = url.split("/git/blobs/")[1];
        const bytes = remoteBlobs.get(sha)!;
        return jsonRes(200, {
          content: uint8ToBase64(bytes),
          encoding: "base64",
        });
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

    const manifest = {
      lastRemoteCommitSha: "commit-0",
      lastSyncTime: 1000,
      files: {
        "Notes/Live.md": { gitSha: baseSha, mtime: 1, size: baseBytes.byteLength },
      },
    };

    await engine.runSync(settings, manifest, "bidirectional");
    expect(adapter.getText("Notes/Live.md")).toBe(
      "Initial\nUser just typed this!"
    );
  });
});
