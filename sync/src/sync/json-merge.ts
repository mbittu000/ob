/**
 * Structural 3-way merge for JSON configuration files
 * (e.g. community-plugins.json, core-plugins.json, plugin data.json).
 * Never emits invalid Git conflict markers into JSON.
 */

export interface JsonMergeResult {
  handled: boolean;
  hasConflict: boolean;
  mergedText: string;
}

export function tryMergeJson(
  baseText: string,
  localText: string,
  remoteText: string
): JsonMergeResult {
  const localVal = safeJsonParse(localText);
  const remoteVal = safeJsonParse(remoteText);
  if (localVal === PARSE_ERROR || remoteVal === PARSE_ERROR) {
    return { handled: false, hasConflict: true, mergedText: "" };
  }

  // Case 1: String arrays (e.g. community-plugins.json) -> union of entries
  if (isStringArray(localVal) && isStringArray(remoteVal)) {
    const merged = Array.from(new Set([...localVal, ...remoteVal]));
    return {
      handled: true,
      hasConflict: false,
      mergedText: JSON.stringify(merged, null, 2) + "\n",
    };
  }

  // Case 2: Plain JSON objects -> recursive 3-way key-level merge
  if (isPlainObject(localVal) && isPlainObject(remoteVal)) {
    const baseParsed = baseText.trim() ? safeJsonParse(baseText) : {};
    const baseObj = isPlainObject(baseParsed) ? baseParsed : {};

    const result = mergePlainObjects(baseObj, localVal, remoteVal);
    if (!result.hasConflict) {
      return {
        handled: true,
        hasConflict: false,
        mergedText: JSON.stringify(result.merged, null, 2) + "\n",
      };
    }

    return { handled: true, hasConflict: true, mergedText: "" };
  }

  return { handled: true, hasConflict: true, mergedText: "" };
}

function mergePlainObjects(
  baseObj: Record<string, unknown>,
  localObj: Record<string, unknown>,
  remoteObj: Record<string, unknown>
): { merged: Record<string, unknown>; hasConflict: boolean } {
  const allKeys = new Set([
    ...Object.keys(baseObj),
    ...Object.keys(localObj),
    ...Object.keys(remoteObj),
  ]);

  const merged: Record<string, unknown> = {};

  for (const key of allKeys) {
    const hasBase = Object.prototype.hasOwnProperty.call(baseObj, key);
    const hasLocal = Object.prototype.hasOwnProperty.call(localObj, key);
    const hasRemote = Object.prototype.hasOwnProperty.call(remoteObj, key);

    const bStr = hasBase ? JSON.stringify(baseObj[key]) : undefined;
    const lStr = hasLocal ? JSON.stringify(localObj[key]) : undefined;
    const rStr = hasRemote ? JSON.stringify(remoteObj[key]) : undefined;

    if (lStr === rStr) {
      if (hasLocal) merged[key] = localObj[key];
    } else if (lStr === bStr) {
      if (hasRemote) merged[key] = remoteObj[key];
    } else if (rStr === bStr) {
      if (hasLocal) merged[key] = localObj[key];
    } else if (
      hasLocal &&
      hasRemote &&
      isPlainObject(localObj[key]) &&
      isPlainObject(remoteObj[key])
    ) {
      const subBase =
        hasBase && isPlainObject(baseObj[key])
          ? (baseObj[key] as Record<string, unknown>)
          : {};
      const sub = mergePlainObjects(
        subBase,
        localObj[key] as Record<string, unknown>,
        remoteObj[key] as Record<string, unknown>
      );
      if (sub.hasConflict) {
        return { merged: {}, hasConflict: true };
      }
      merged[key] = sub.merged;
    } else {
      // Both modified the same leaf key to different values
      return { merged: {}, hasConflict: true };
    }
  }

  return { merged, hasConflict: false };
}

const PARSE_ERROR = Symbol("PARSE_ERROR");

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return PARSE_ERROR;
  }
}

function isStringArray(val: unknown): val is string[] {
  return Array.isArray(val) && val.every((item) => typeof item === "string");
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}
