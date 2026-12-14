import { requestUrl } from "obsidian";
import { RequestFn } from "./client";

export const UPDATE_REPO = "mbittu000/gsync";
const UPDATE_BRANCH = "main";

export interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  source: "release" | "main";
  assetUrls: {
    manifest: string;
    mainJs: string;
    stylesCss: string;
  };
}

interface RemoteManifest {
  id?: string;
  version?: string;
}

interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
}

interface GitHubReleaseResponse {
  tag_name?: string;
  assets?: GitHubReleaseAsset[];
}

export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export async function checkForPluginUpdate(
  currentVersion: string,
  req: RequestFn = requestUrl
): Promise<UpdateCheckResult> {
  const cacheBust = `t=${Date.now()}`;

  // 1. Try latest GitHub Release first (if release assets exist)
  try {
    const relRes = await req({
      url: `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`,
      method: "GET",
      headers: { Accept: "application/vnd.github+json" },
      throw: false,
    });

    if (relRes.status === 200 && relRes.json) {
      const release = relRes.json as GitHubReleaseResponse;
      const assets = release.assets ?? [];
      const manifestAsset = assets.find((a) => a.name === "manifest.json");
      const mainAsset = assets.find((a) => a.name === "main.js");
      const stylesAsset = assets.find((a) => a.name === "styles.css");

      if (manifestAsset && mainAsset && stylesAsset) {
        const latestVersion = (release.tag_name ?? currentVersion).replace(
          /^v/i,
          ""
        );
        return {
          hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
          currentVersion,
          latestVersion,
          source: "release",
          assetUrls: {
            manifest: manifestAsset.browser_download_url,
            mainJs: mainAsset.browser_download_url,
            stylesCss: stylesAsset.browser_download_url,
          },
        };
      }
    }
  } catch {
    // Fall back to main branch raw files
  }

  // 2. Fallback: check manifest.json directly on main branch
  const rawBase = `https://raw.githubusercontent.com/${UPDATE_REPO}/${UPDATE_BRANCH}`;
  const manifestRes = await req({
    url: `${rawBase}/manifest.json?${cacheBust}`,
    method: "GET",
    throw: false,
  });

  if (manifestRes.status < 200 || manifestRes.status >= 300) {
    throw new Error(
      `Failed to check for updates (HTTP ${manifestRes.status}).`
    );
  }

  const remoteManifest = (manifestRes.json ??
    JSON.parse(manifestRes.text)) as RemoteManifest;
  const latestVersion = (remoteManifest.version ?? currentVersion).replace(
    /^v/i,
    ""
  );

  return {
    hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
    currentVersion,
    latestVersion,
    source: "main",
    assetUrls: {
      manifest: `${rawBase}/manifest.json?${cacheBust}`,
      mainJs: `${rawBase}/main.js?${cacheBust}`,
      stylesCss: `${rawBase}/styles.css?${cacheBust}`,
    },
  };
}

export async function downloadPluginFiles(
  urls: UpdateCheckResult["assetUrls"],
  req: RequestFn = requestUrl
): Promise<{ manifest: ArrayBuffer; mainJs: ArrayBuffer; stylesCss: ArrayBuffer }> {
  const fetchBytes = async (url: string, label: string): Promise<ArrayBuffer> => {
    const res = await req({ url, method: "GET", throw: false });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Failed to download ${label} (HTTP ${res.status}).`);
    }
    if (res.arrayBuffer && res.arrayBuffer.byteLength > 0) {
      return res.arrayBuffer;
    }
    const encoded = new TextEncoder().encode(res.text ?? "");
    return encoded.buffer.slice(
      encoded.byteOffset,
      encoded.byteOffset + encoded.byteLength
    ) as ArrayBuffer;
  };

  const [manifest, mainJs, stylesCss] = await Promise.all([
    fetchBytes(urls.manifest, "manifest.json"),
    fetchBytes(urls.mainJs, "main.js"),
    fetchBytes(urls.stylesCss, "styles.css"),
  ]);

  return { manifest, mainJs, stylesCss };
}
