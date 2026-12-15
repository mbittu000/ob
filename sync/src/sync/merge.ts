/**
 * Pure TypeScript 3-way line-level merge for Markdown and text files.
 * Merges non-overlapping edits automatically and emits standard conflict
 * markers when both sides edit the same lines differently.
 */

export interface MergeResult {
  mergedText: string;
  hasConflict: boolean;
}

interface EditHunk {
  baseStart: number;
  baseEnd: number;
  lines: string[];
}

export function threeWayMerge(
  baseText: string,
  localText: string,
  remoteText: string,
  localLabel = "LOCAL",
  remoteLabel = "REMOTE"
): MergeResult {
  const normBase = baseText.replace(/\r\n/g, "\n");
  const normLocal = localText.replace(/\r\n/g, "\n");
  const normRemote = remoteText.replace(/\r\n/g, "\n");

  if (normLocal === normRemote) {
    return { mergedText: normLocal, hasConflict: false };
  }
  if (normLocal === normBase) {
    return { mergedText: normRemote, hasConflict: false };
  }
  if (normRemote === normBase) {
    return { mergedText: normLocal, hasConflict: false };
  }

  const baseLines = splitLines(normBase);
  const localLines = splitLines(normLocal);
  const remoteLines = splitLines(normRemote);

  // Without a common base, trim matching prefix/suffix lines so only the
  // differing section conflicts instead of duplicating the entire file.
  if (normBase === "" && normLocal !== "" && normRemote !== "") {
    let prefix = 0;
    while (
      prefix < localLines.length &&
      prefix < remoteLines.length &&
      localLines[prefix] === remoteLines[prefix]
    ) {
      prefix++;
    }
    let localEnd = localLines.length;
    let remoteEnd = remoteLines.length;
    while (
      localEnd > prefix &&
      remoteEnd > prefix &&
      localLines[localEnd - 1] === remoteLines[remoteEnd - 1]
    ) {
      localEnd--;
      remoteEnd--;
    }

    const output: string[] = [
      ...localLines.slice(0, prefix),
      `<<<<<<< ${localLabel}`,
      ...localLines.slice(prefix, localEnd),
      "=======",
      ...remoteLines.slice(prefix, remoteEnd),
      `>>>>>>> ${remoteLabel}`,
      ...localLines.slice(localEnd),
    ];
    return { mergedText: output.join("\n"), hasConflict: true };
  }

  const localHunks = computeEditHunks(baseLines, localLines);
  const remoteHunks = computeEditHunks(baseLines, remoteLines);

  const output: string[] = [];
  let hasConflict = false;
  let basePos = 0;
  let li = 0;
  let ri = 0;

  while (li < localHunks.length || ri < remoteHunks.length) {
    const lh = localHunks[li];
    const rh = remoteHunks[ri];

    if (lh && (!rh || lh.baseEnd < rh.baseStart || (lh.baseEnd === rh.baseStart && lh.baseStart < lh.baseEnd && rh.baseStart < rh.baseEnd))) {
      // Only local changed before rh
      pushSlice(output, baseLines, basePos, lh.baseStart);
      output.push(...lh.lines);
      basePos = lh.baseEnd;
      li++;
      continue;
    }

    if (rh && (!lh || rh.baseEnd < lh.baseStart || (rh.baseEnd === lh.baseStart && rh.baseStart < rh.baseEnd && lh.baseStart < lh.baseEnd))) {
      // Only remote changed before lh
      pushSlice(output, baseLines, basePos, rh.baseStart);
      output.push(...rh.lines);
      basePos = rh.baseEnd;
      ri++;
      continue;
    }

    // Both lh and rh exist and overlap (or both insert at the exact same point)
    if (lh && rh) {
      const overlapStart = Math.min(lh.baseStart, rh.baseStart);
      let overlapEnd = Math.max(lh.baseEnd, rh.baseEnd);
      const localGroup: EditHunk[] = [lh];
      const remoteGroup: EditHunk[] = [rh];
      li++;
      ri++;

      // Expand overlap cluster if subsequent hunks also touch the merged range
      let expanded = true;
      while (expanded) {
        expanded = false;
        while (li < localHunks.length && localHunks[li].baseStart <= overlapEnd) {
          overlapEnd = Math.max(overlapEnd, localHunks[li].baseEnd);
          localGroup.push(localHunks[li]);
          li++;
          expanded = true;
        }
        while (ri < remoteHunks.length && remoteHunks[ri].baseStart <= overlapEnd) {
          overlapEnd = Math.max(overlapEnd, remoteHunks[ri].baseEnd);
          remoteGroup.push(remoteHunks[ri]);
          ri++;
          expanded = true;
        }
      }

      pushSlice(output, baseLines, basePos, overlapStart);

      const localMerged = applyHunksToSlice(baseLines, overlapStart, overlapEnd, localGroup);
      const remoteMerged = applyHunksToSlice(baseLines, overlapStart, overlapEnd, remoteGroup);

      if (arraysEqual(localMerged, remoteMerged)) {
        output.push(...localMerged);
      } else {
        hasConflict = true;
        output.push(`<<<<<<< ${localLabel}`);
        output.push(...localMerged);
        output.push("=======");
        output.push(...remoteMerged);
        output.push(`>>>>>>> ${remoteLabel}`);
      }

      basePos = overlapEnd;
    }
  }

  pushSlice(output, baseLines, basePos, baseLines.length);

  return {
    mergedText: output.join("\n"),
    hasConflict,
  };
}

function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, "\n").split("\n");
}

function pushSlice(target: string[], src: string[], start: number, end: number): void {
  for (let i = start; i < end; i++) {
    target.push(src[i]);
  }
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function applyHunksToSlice(
  baseLines: string[],
  start: number,
  end: number,
  hunks: EditHunk[]
): string[] {
  const out: string[] = [];
  let pos = start;
  for (const h of hunks) {
    pushSlice(out, baseLines, pos, h.baseStart);
    out.push(...h.lines);
    pos = h.baseEnd;
  }
  pushSlice(out, baseLines, pos, end);
  return out;
}

/**
 * Computes edit hunks from `base` to `target` using LCS dynamic programming.
 * For very large files (> 4000 lines), trims common prefix/suffix first.
 */
function computeEditHunks(base: string[], target: string[]): EditHunk[] {
  let prefix = 0;
  while (
    prefix < base.length &&
    prefix < target.length &&
    base[prefix] === target[prefix]
  ) {
    prefix++;
  }

  let baseEnd = base.length;
  let targetEnd = target.length;
  while (
    baseEnd > prefix &&
    targetEnd > prefix &&
    base[baseEnd - 1] === target[targetEnd - 1]
  ) {
    baseEnd--;
    targetEnd--;
  }

  const bSlice = base.slice(prefix, baseEnd);
  const tSlice = target.slice(prefix, targetEnd);

  if (bSlice.length === 0 && tSlice.length === 0) {
    return [];
  }

  // Guard against O(N*M) memory explosion on huge files
  if (bSlice.length * tSlice.length > 4_000_000) {
    return [
      {
        baseStart: prefix,
        baseEnd,
        lines: tSlice,
      },
    ];
  }

  const n = bSlice.length;
  const m = tSlice.length;
  const dp = new Int32Array((n + 1) * (m + 1));
  const cols = m + 1;

  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (bSlice[i] === tSlice[j]) {
        dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)] + 1;
      } else {
        const down = dp[(i + 1) * cols + j];
        const right = dp[i * cols + (j + 1)];
        dp[i * cols + j] = down >= right ? down : right;
      }
    }
  }

  const hunks: EditHunk[] = [];
  let i = 0;
  let j = 0;

  while (i < n || j < m) {
    if (i < n && j < m && bSlice[i] === tSlice[j]) {
      i++;
      j++;
      continue;
    }

    const hunkBaseStart = prefix + i;
    const hunkLines: string[] = [];

    while (i < n || j < m) {
      if (i < n && j < m && bSlice[i] === tSlice[j]) {
        break;
      }
      const down = i < n ? dp[(i + 1) * cols + j] : -1;
      const right = j < m ? dp[i * cols + (j + 1)] : -1;
      if (j < m && (i >= n || right >= down)) {
        hunkLines.push(tSlice[j]);
        j++;
      } else {
        i++;
      }
    }

    hunks.push({
      baseStart: hunkBaseStart,
      baseEnd: prefix + i,
      lines: hunkLines,
    });
  }

  return hunks;
}
