import { describe, expect, it } from "vitest";
import { RequestUrlParam, RequestUrlResponse } from "obsidian";
import {
  checkForPluginUpdate,
  compareSemver,
  downloadPluginFiles,
} from "../src/github/updater";

describe("plugin self-updater", () => {
  it("compares semantic versions accurately", () => {
    expect(compareSemver("1.0.1", "1.0.0")).toBe(1);
    expect(compareSemver("v1.2.0", "1.1.9")).toBe(1);
    expect(compareSemver("1.0.0", "1.0.0")).toBe(0);
    expect(compareSemver("1.0.0", "1.0.1")).toBe(-1);
  });

  it("detects updates from GitHub Releases when release assets exist", async () => {
    const req = async (param: RequestUrlParam): Promise<RequestUrlResponse> => {
      if (param.url.includes("/releases/latest")) {
        return {
          status: 200,
          headers: {},
          text: "",
          arrayBuffer: new ArrayBuffer(0),
          json: {
            tag_name: "v1.2.0",
            assets: [
              { name: "manifest.json", browser_download_url: "https://example.com/manifest.json" },
              { name: "main.js", browser_download_url: "https://example.com/main.js" },
              { name: "styles.css", browser_download_url: "https://example.com/styles.css" },
            ],
          },
        };
      }
      throw new Error(`Unexpected URL: ${param.url}`);
    };

    const res = await checkForPluginUpdate("1.0.0", req);
    expect(res.hasUpdate).toBe(true);
    expect(res.source).toBe("release");
    expect(res.latestVersion).toBe("1.2.0");
  });

  it("falls back to main branch manifest.json when no release exists", async () => {
    const req = async (param: RequestUrlParam): Promise<RequestUrlResponse> => {
      if (param.url.includes("/releases/latest")) {
        return {
          status: 404,
          headers: {},
          text: "Not Found",
          arrayBuffer: new ArrayBuffer(0),
          json: {},
        };
      }
      if (param.url.includes("raw.githubusercontent.com/mbittu000/ob/main/sync/manifest.json")) {
        return {
          status: 200,
          headers: {},
          text: '{"id":"onsync","version":"1.0.1"}',
          arrayBuffer: new ArrayBuffer(0),
          json: { id: "onsync", version: "1.0.1" },
        };
      }
      throw new Error(`Unexpected URL: ${param.url}`);
    };

    const res = await checkForPluginUpdate("1.0.0", req);
    expect(res.hasUpdate).toBe(true);
    expect(res.source).toBe("main");
    expect(res.latestVersion).toBe("1.0.1");

    const dlReq = async (param: RequestUrlParam): Promise<RequestUrlResponse> => ({
      status: 200,
      headers: {},
      text: `content:${param.url}`,
      arrayBuffer: new ArrayBuffer(0),
      json: {},
    });
    const files = await downloadPluginFiles(res.assetUrls, dlReq);
    expect(files.mainJs.byteLength).toBeGreaterThan(0);
    expect(files.manifest.byteLength).toBeGreaterThan(0);
    expect(files.stylesCss.byteLength).toBeGreaterThan(0);
  });
});
