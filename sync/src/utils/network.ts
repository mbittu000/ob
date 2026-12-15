import { GitHubApiError } from "../github/client";

const NETWORK_ERROR_PATTERNS = [
  "err_internet_disconnected",
  "err_network_changed",
  "err_name_not_resolved",
  "err_connection_",
  "err_timed_out",
  "err_address_unreachable",
  "failed to fetch",
  "networkerror",
  "network request failed",
  "load failed",
  "enotfound",
  "econnrefused",
  "econnreset",
  "etimedout",
  "eai_again",
  "offline",
];

export function isDeviceOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function isOfflineOrNetworkError(err: unknown): boolean {
  if (isDeviceOffline()) return true;
  if (err instanceof GitHubApiError) {
    return err.status === 0;
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return NETWORK_ERROR_PATTERNS.some((pattern) => msg.includes(pattern));
}
