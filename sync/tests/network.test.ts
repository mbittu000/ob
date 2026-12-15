import { afterEach, describe, expect, it, vi } from "vitest";
import { GitHubApiError } from "../src/github/client";
import {
  isDeviceOffline,
  isOfflineOrNetworkError,
} from "../src/utils/network";

describe("network offline detection", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("detects navigator.onLine === false as offline", () => {
    vi.stubGlobal("navigator", { onLine: false });
    expect(isDeviceOffline()).toBe(true);
    expect(isOfflineOrNetworkError(new Error("anything"))).toBe(true);
  });

  it("classifies network/DNS failures as offline errors but keeps API auth errors as real errors", () => {
    vi.stubGlobal("navigator", { onLine: true });
    expect(
      isOfflineOrNetworkError(new Error("net::ERR_INTERNET_DISCONNECTED"))
    ).toBe(true);
    expect(isOfflineOrNetworkError(new Error("Failed to fetch"))).toBe(true);
    expect(isOfflineOrNetworkError(new Error("getaddrinfo ENOTFOUND api.github.com"))).toBe(
      true
    );
    expect(isOfflineOrNetworkError(new GitHubApiError(0, ""))).toBe(true);

    expect(isOfflineOrNetworkError(new GitHubApiError(401, "Bad credentials"))).toBe(
      false
    );
    expect(isOfflineOrNetworkError(new GitHubApiError(404, "Not Found"))).toBe(
      false
    );
  });
});
