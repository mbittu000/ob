import { requestUrl } from "obsidian";
import { RequestFn } from "./client";

export const UPDATE_REPO = "mbittu000/ob";
const UPDATE_BRANCH = "main";
const UPDATE_SUBDIR = "sync";
const ZIP_ASSET_NAME = "onsync.zip";

export interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  source: "release" | "main";
  zipUrl?: string;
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

  // 1. Try latest GitHub Release first (if matching release assets exist)
  try {
    const relRes = await req({
      url: `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`,
      method: "GET",
      headers: { Accept: "application/vnd.github+json" },
      throw: false,
    });

    if (relRes.status === 200 && relRes.json) {
      const release = relRes.json as GitHubReleaseResponse;
      const tag = release.tag_name ?? "";
      const assets = release.assets ?? [];

      if (!/^pilot-/i.test(tag)) {
        const latestVersion = tag.replace(/^(sync-)?v?/i, "") || currentVersion;
        const manifestAsset = assets.find((a) => a.name === "manifest.json");
        const mainAsset = assets.find((a) => a.name === "main.js");
        const stylesAsset = assets.find((a) => a.name === "styles.css");

        if (
          manifestAsset &&
          mainAsset &&
          stylesAsset &&
          compareSemver(latestVersion, currentVersion) > 0
        ) {
          return {
            hasUpdate: true,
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

        const zipAsset = assets.find((a) => a.name === ZIP_ASSET_NAME);
        if (zipAsset && compareSemver(latestVersion, currentVersion) > 0) {
          return {
            hasUpdate: true,
            currentVersion,
            latestVersion,
            source: "release",
            zipUrl: zipAsset.browser_download_url,
            assetUrls: {
              manifest: zipAsset.browser_download_url,
              mainJs: zipAsset.browser_download_url,
              stylesCss: zipAsset.browser_download_url,
            },
          };
        }
      }
    }
  } catch {
    // Fall back to main branch raw files
  }

  // 2. Fallback: check sync/manifest.json directly on main branch
  const rawBase = `https://raw.githubusercontent.com/${UPDATE_REPO}/${UPDATE_BRANCH}`;
  const manifestRes = await req({
    url: `${rawBase}/${UPDATE_SUBDIR}/manifest.json?${cacheBust}`,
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
      manifest: `${rawBase}/${UPDATE_SUBDIR}/manifest.json?${cacheBust}`,
      mainJs: `${rawBase}/${UPDATE_SUBDIR}/main.js?${cacheBust}`,
      stylesCss: `${rawBase}/${UPDATE_SUBDIR}/styles.css?${cacheBust}`,
    },
  };
}

async function inflateRaw(compressed: Uint8Array): Promise<ArrayBuffer> {
  const ds = new DecompressionStream("deflate-raw");
  const outPromise = new Response(ds.readable).arrayBuffer();
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  await writer.write(copy);
  await writer.close();
  return outPromise;
}

export async function extractPluginFilesFromZip(
  zipBuffer: ArrayBuffer
): Promise<{ manifest: ArrayBuffer; mainJs: ArrayBuffer; stylesCss: ArrayBuffer }> {
  const bytes = new Uint8Array(zipBuffer);
  const view = new DataView(zipBuffer);

  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid plugin zip archive (missing EOCD).");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  let cursor = view.getUint32(eocdOffset + 16, true);
  const extracted = new Map<string, ArrayBuffer>();

  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error("Invalid plugin zip archive (corrupt central directory).");
    }
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const entryName = new TextDecoder().decode(
      bytes.subarray(cursor + 46, cursor + 46 + nameLen)
    );
    cursor += 46 + nameLen + extraLen + commentLen;

    const baseName = entryName.split("/").pop() ?? "";
    if (
      baseName !== "manifest.json" &&
      baseName !== "main.js" &&
      baseName !== "styles.css"
    ) {
      continue;
    }

    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error(`Invalid local header for ${baseName}.`);
    }
    const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const payload = bytes.subarray(dataStart, dataStart + compressedSize);

    if (method === 0) {
      const out = new Uint8Array(payload.byteLength);
      out.set(payload);
      extracted.set(baseName, out.buffer);
    } else if (method === 8) {
      extracted.set(baseName, await inflateRaw(payload));
    } else {
      throw new Error(`Unsupported zip compression method ${method} for ${baseName}.`);
    }
  }

  const manifest = extracted.get("manifest.json");
  const mainJs = extracted.get("main.js");
  const stylesCss = extracted.get("styles.css");
  if (!manifest || !mainJs || !stylesCss) {
    throw new Error("Plugin zip is missing required files (manifest.json, main.js, styles.css).");
  }

  return { manifest, mainJs, stylesCss };
}

export async function downloadPluginFiles(
  urls: UpdateCheckResult["assetUrls"],
  req: RequestFn = requestUrl,
  zipUrl?: string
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

  if (zipUrl) {
    const zipBytes = await fetchBytes(zipUrl, ZIP_ASSET_NAME);
    return extractPluginFilesFromZip(zipBytes);
  }

  const [manifest, mainJs, stylesCss] = await Promise.all([
    fetchBytes(urls.manifest, "manifest.json"),
    fetchBytes(urls.mainJs, "main.js"),
    fetchBytes(urls.stylesCss, "styles.css"),
  ]);

  return { manifest, mainJs, stylesCss };
}
