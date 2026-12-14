import { requestUrl, RequestUrlParam, RequestUrlResponse } from "obsidian";
import { RemoteTreeEntry } from "../types";
import { base64ToUint8, uint8ToBase64 } from "../utils/hash";

export interface GitHubUser {
  login: string;
  name: string | null;
  avatar_url: string;
}

export interface GitHubRepoSummary {
  full_name: string;
  default_branch: string;
  private: boolean;
  updated_at: string;
}

export interface GitHubBranchSummary {
  name: string;
  commit: { sha: string };
}

export interface GitHubCommitSummary {
  sha: string;
  commit: {
    message: string;
    author: { name: string; date: string };
  };
}

export interface TreeUpdateEntry {
  path: string;
  mode: "100644" | "100755" | "040000" | "160000" | "120000";
  type: "blob" | "tree" | "commit";
  sha: string | null;
}

export type RequestFn = (param: RequestUrlParam) => Promise<RequestUrlResponse>;

export class GitHubApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(`GitHub API (${status}): ${message}`);
    this.status = status;
  }
}

const API_BASE = "https://api.github.com";

export function parseOwnerRepo(repoStr: string): { owner: string; repo: string } {
  const parts = repoStr.trim().split("/").filter(Boolean);
  if (parts.length !== 2) {
    throw new Error(`Invalid repository "${repoStr}". Expected "owner/repo".`);
  }
  return { owner: parts[0], repo: parts[1] };
}

export class GitHubClient {
  private getToken: () => string | null;
  private req: RequestFn;

  constructor(getToken: () => string | null, req: RequestFn = requestUrl) {
    this.getToken = getToken;
    this.req = req;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    retries = 3
  ): Promise<T> {
    const token = this.getToken();
    if (!token) {
      throw new Error(
        "GitHub token not found. Select or create an Obsidian Secret in plugin settings."
      );
    }

    const url = path.startsWith("http") ? path : `${API_BASE}${path}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    for (let attempt = 0; attempt <= retries; attempt++) {
      const res = await this.req({
        url,
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        throw: false,
      });

      if (res.status >= 200 && res.status < 300) {
        return (res.json ?? {}) as T;
      }

      if ((res.status === 403 || res.status === 429) && attempt < retries) {
        const retryAfter = Number(res.headers?.["retry-after"] ?? 0);
        const waitMs =
          retryAfter > 0 ? retryAfter * 1000 : 1000 * Math.pow(2, attempt);
        await sleep(waitMs);
        continue;
      }

      const msg =
        (res.json as { message?: string } | undefined)?.message ??
        res.text ??
        `HTTP ${res.status}`;
      throw new GitHubApiError(res.status, msg);
    }

    throw new Error("GitHub request exceeded maximum retries.");
  }

  async getAuthenticatedUser(): Promise<GitHubUser> {
    return this.request<GitHubUser>("GET", "/user");
  }

  async listUserRepos(): Promise<GitHubRepoSummary[]> {
    return this.request<GitHubRepoSummary[]>(
      "GET",
      "/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member"
    );
  }

  async listRepoBranches(
    owner: string,
    repo: string
  ): Promise<GitHubBranchSummary[]> {
    return this.request<GitHubBranchSummary[]>(
      "GET",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100`
    );
  }

  /**
   * Returns the head commit SHA for a branch, or null if the branch or repo is empty.
   */
  async getBranchHeadSha(
    owner: string,
    repo: string,
    branch: string
  ): Promise<string | null> {
    try {
      const ref = await this.request<{ object: { sha: string } }>(
        "GET",
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodePathSegments(branch)}`
      );
      return ref.object.sha;
    } catch (err) {
      if (err instanceof GitHubApiError && (err.status === 404 || err.status === 409)) {
        return null;
      }
      throw err;
    }
  }

  async getCommitTreeSha(
    owner: string,
    repo: string,
    commitSha: string
  ): Promise<string> {
    const commit = await this.request<{ tree: { sha: string } }>(
      "GET",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${commitSha}`
    );
    return commit.tree.sha;
  }

  async getRecursiveTree(
    owner: string,
    repo: string,
    treeSha: string
  ): Promise<{ entries: RemoteTreeEntry[]; truncated: boolean }> {
    const res = await this.request<{
      tree: RemoteTreeEntry[];
      truncated: boolean;
    }>(
      "GET",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${treeSha}?recursive=1`
    );
    return {
      entries: res.tree.filter((e) => e.type === "blob"),
      truncated: Boolean(res.truncated),
    };
  }

  async getBlob(owner: string, repo: string, blobSha: string): Promise<Uint8Array> {
    const res = await this.request<{ content: string; encoding: string }>(
      "GET",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${blobSha}`
    );
    if (res.encoding !== "base64") {
      throw new Error(`Unsupported blob encoding: ${res.encoding}`);
    }
    return base64ToUint8(res.content);
  }

  async createBlob(
    owner: string,
    repo: string,
    bytes: Uint8Array
  ): Promise<string> {
    const res = await this.request<{ sha: string }>(
      "POST",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs`,
      {
        content: uint8ToBase64(bytes),
        encoding: "base64",
      }
    );
    return res.sha;
  }

  async createTree(
    owner: string,
    repo: string,
    baseTreeSha: string | null,
    entries: TreeUpdateEntry[]
  ): Promise<string> {
    const payload: Record<string, unknown> = { tree: entries };
    if (baseTreeSha) {
      payload.base_tree = baseTreeSha;
    }
    const res = await this.request<{ sha: string }>(
      "POST",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees`,
      payload
    );
    return res.sha;
  }

  async createCommit(
    owner: string,
    repo: string,
    message: string,
    treeSha: string,
    parents: string[]
  ): Promise<string> {
    const res = await this.request<{ sha: string }>(
      "POST",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits`,
      { message, tree: treeSha, parents }
    );
    return res.sha;
  }

  async updateBranchRef(
    owner: string,
    repo: string,
    branch: string,
    commitSha: string
  ): Promise<void> {
    await this.request(
      "PATCH",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodePathSegments(branch)}`,
      { sha: commitSha, force: false }
    );
  }

  async createBranchRef(
    owner: string,
    repo: string,
    branch: string,
    commitSha: string
  ): Promise<void> {
    await this.request(
      "POST",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`,
      { ref: `refs/heads/${branch}`, sha: commitSha }
    );
  }

  /**
   * Initializes a completely empty repository using the Contents API so Git Data API refs exist.
   */
  async initializeEmptyRepoWithFile(
    owner: string,
    repo: string,
    branch: string,
    path: string,
    bytes: Uint8Array,
    message: string
  ): Promise<string> {
    const res = await this.request<{ commit: { sha: string } }>(
      "PUT",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePathSegments(path)}`,
      {
        message,
        content: uint8ToBase64(bytes),
        branch,
      }
    );
    return res.commit.sha;
  }

  async getFileCommits(
    owner: string,
    repo: string,
    branch: string,
    path: string,
    perPage = 20
  ): Promise<GitHubCommitSummary[]> {
    return this.request<GitHubCommitSummary[]>(
      "GET",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(path)}&per_page=${perPage}`
    );
  }

  async getFileContentAtCommit(
    owner: string,
    repo: string,
    commitSha: string,
    path: string
  ): Promise<Uint8Array> {
    const res = await this.request<{ content?: string; encoding?: string }>(
      "GET",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePathSegments(path)}?ref=${encodeURIComponent(commitSha)}`
    );
    if (!res.content || res.encoding !== "base64") {
      throw new Error(`Could not decode file "${path}" at commit ${commitSha}`);
    }
    return base64ToUint8(res.content);
  }
}

function encodePathSegments(path: string): string {
  return path
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
