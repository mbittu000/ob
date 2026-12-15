/**
 * Default exclusions and .syncignore glob matcher.
 * Keeps PC and Android workspace layouts separate while syncing notes,
 * templates, plugins, themes, snippets, and settings.
 */

export const DEFAULT_IGNORE_PATTERNS: string[] = [
  ".git/**",
  ".git",
  ".obsidian/workspace*.json",
  ".obsidian/appearance.json",
  ".obsidian/cache/**",
  ".obsidian/indexeddb/**",
  ".obsidian/plugins/onsync/data.json",
  ".obsidian/plugins/onsync/sync-state.json",
  "**/* (conflict *)*",
  "**/.DS_Store",
  "**/Thumbs.db",
  "**/desktop.ini",
];

interface CompiledRule {
  negated: boolean;
  regex: RegExp;
}

export class IgnoreMatcher {
  private rules: CompiledRule[] = [];

  constructor(customPatterns: string[] = [], syncObsidianConfig = true) {
    const patterns = [...DEFAULT_IGNORE_PATTERNS];
    if (!syncObsidianConfig) {
      patterns.push(".obsidian/**");
    }
    patterns.push(...customPatterns);
    this.rules = patterns
      .map((raw) => raw.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"))
      .map((line) => compileRule(line));
  }

  static fromSyncIgnoreText(
    syncIgnoreContent: string | null,
    syncObsidianConfig = true
  ): IgnoreMatcher {
    const lines = syncIgnoreContent ? syncIgnoreContent.split(/\r?\n/) : [];
    return new IgnoreMatcher(lines, syncObsidianConfig);
  }

  isIgnored(relativePath: string): boolean {
    const normalized = normalizePath(relativePath);
    let ignored = false;
    for (const rule of this.rules) {
      if (rule.regex.test(normalized)) {
        ignored = !rule.negated;
      }
    }
    return ignored;
  }
}

export function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

function compileRule(rawPattern: string): CompiledRule {
  let pattern = rawPattern;
  let negated = false;
  if (pattern.startsWith("!")) {
    negated = true;
    pattern = pattern.slice(1).trim();
  }

  pattern = pattern.replace(/\\/g, "/");
  const isAnchored = pattern.startsWith("/");
  if (isAnchored) {
    pattern = pattern.slice(1);
  }

  const isDirOnly = pattern.endsWith("/");
  if (isDirOnly) {
    pattern = pattern.slice(0, -1);
  }

  const globRegex = globToRegexBody(pattern);
  let regexStr: string;
  if (isAnchored || pattern.includes("/")) {
    regexStr = isDirOnly
      ? `^${globRegex}(?:/.*)?$`
      : `^${globRegex}(?:/.*)?$`;
  } else {
    // Pattern without slash matches basename at any depth
    regexStr = `(?:^|/)${globRegex}(?:/.*)?$`;
  }

  return {
    negated,
    regex: new RegExp(regexStr),
  };
}

function globToRegexBody(glob: string): string {
  let out = "";
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 3;
          continue;
        }
        out += ".*";
        i += 2;
        continue;
      }
      out += "[^/]*";
      i += 1;
    } else if (ch === "?") {
      out += "[^/]";
      i += 1;
    } else if ("+.^$|()[]{}".includes(ch)) {
      out += "\\" + ch;
      i += 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}
