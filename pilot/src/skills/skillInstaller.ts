import { requestUrl } from "obsidian";
import { parseSkillMarkdown, toSkillSlug, type SkillsStore } from "./skillsStore";

export type ParsedSkillSource =
  | { kind: "direct-md"; url: string; slug: string }
  | { kind: "github"; owner: string; repo: string; subPath?: string; skillFilter?: string }
  | { kind: "npm"; pkg: string; skillFilter?: string };

export interface DiscoveredRemoteSkill {
  slug: string;
  name: string;
  description: string;
  skillMdUrl: string;
  references: Array<{ name: string; url: string }>;
}

export function parseSkillSource(rawInput: string): ParsedSkillSource {
  let cleaned = rawInput.trim();
  // Allow pasting full CLI commands like: npx skills add https://github.com/owner/repo --skill foo
  cleaned = cleaned.replace(/^(?:npx\s+)?skills\s+add\s+/i, "").trim();

  let skillFilter: string | undefined;
  const flagMatch = cleaned.match(/--skill\s+([^\s]+)/i);
  if (flagMatch) {
    skillFilter = flagMatch[1].replace(/^["']|["']$/g, "");
    cleaned = cleaned.replace(flagMatch[0], "").trim();
  }

  if (/^https?:\/\/.*\.md(?:\?.*)?$/i.test(cleaned)) {
    const rawName = cleaned.split("/").pop()?.split("?")[0] || "custom-skill.md";
    return { kind: "direct-md", url: cleaned, slug: toSkillSlug(rawName) };
  }

  const ghMatch = cleaned.match(
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+)(?:\/tree\/[^/\s]+\/([^\s#?]+))?/i
  );
  if (ghMatch) {
    return {
      kind: "github",
      owner: ghMatch[1],
      repo: ghMatch[2].replace(/\.git$/i, ""),
      subPath: ghMatch[3],
      skillFilter
    };
  }

  const ownerRepoMatch = cleaned.match(/^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)$/);
  if (ownerRepoMatch && !cleaned.startsWith("@")) {
    return {
      kind: "github",
      owner: ownerRepoMatch[1],
      repo: ownerRepoMatch[2].replace(/\.git$/i, ""),
      skillFilter
    };
  }

  if (!cleaned) {
    throw new Error("Enter a GitHub URL, owner/repo, or npm package name.");
  }

  return { kind: "npm", pkg: cleaned, skillFilter };
}

export function groupSkillPaths(
  paths: string[],
  buildRawUrl: (path: string) => string,
  subPathPrefix?: string,
  skillFilter?: string
): Array<{ slug: string; skillMdPath: string; skillMdUrl: string; references: Array<{ name: string; url: string }> }> {
  const normPrefix = subPathPrefix ? subPathPrefix.replace(/^\/+|\/+$/g, "") : "";
  const scoped = paths
    .map((p) => p.replace(/^\/+/, ""))
    .filter((p) => !normPrefix || p.startsWith(normPrefix));

  const skillMdPaths = scoped.filter((p) => /(?:^|\/)SKILL\.md$/i.test(p));
  const results: Array<{
    slug: string;
    skillMdPath: string;
    skillMdUrl: string;
    references: Array<{ name: string; url: string }>;
  }> = [];

  for (const sp of skillMdPaths) {
    const dir = sp.includes("/") ? sp.slice(0, sp.lastIndexOf("/")) : "";
    const slug = toSkillSlug(dir ? dir.split("/").pop() || "skill" : "skill");
    if (skillFilter && slug !== toSkillSlug(skillFilter)) continue;

    const refPrefix = dir ? `${dir}/references/` : "references/";
    const references = scoped
      .filter((p) => p.startsWith(refPrefix) && p.toLowerCase().endsWith(".md"))
      .map((p) => ({
        name: p.split("/").pop() || "REF.md",
        url: buildRawUrl(p)
      }));

    results.push({
      slug,
      skillMdPath: sp,
      skillMdUrl: buildRawUrl(sp),
      references
    });
  }

  return results;
}

async function fetchText(url: string): Promise<string> {
  const res = await requestUrl({ url, method: "GET", throw: false });
  if (res.status >= 400) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return res.text;
}

export async function discoverRemoteSkills(rawInput: string): Promise<DiscoveredRemoteSkill[]> {
  const source = parseSkillSource(rawInput);

  if (source.kind === "direct-md") {
    const raw = await fetchText(source.url);
    const parsed = parseSkillMarkdown(source.slug, raw, source.slug);
    return [
      {
        slug: parsed.slug,
        name: parsed.name,
        description: parsed.description,
        skillMdUrl: source.url,
        references: []
      }
    ];
  }

  let grouped: ReturnType<typeof groupSkillPaths> = [];

  if (source.kind === "github") {
    const treeUrl = `https://api.github.com/repos/${source.owner}/${source.repo}/git/trees/HEAD?recursive=1`;
    const res = await requestUrl({
      url: treeUrl,
      method: "GET",
      headers: { "User-Agent": "go-pilot-obsidian" },
      throw: false
    });
    if (res.status >= 400) {
      throw new Error(`GitHub lookup failed (HTTP ${res.status}). Check repo URL or rate limit.`);
    }
    const json = res.json as { tree?: Array<{ path?: string; type?: string }> };
    const paths = (json.tree ?? [])
      .filter((t) => t.type === "blob" && typeof t.path === "string")
      .map((t) => t.path as string);

    grouped = groupSkillPaths(
      paths,
      (p) => `https://raw.githubusercontent.com/${source.owner}/${source.repo}/HEAD/${p}`,
      source.subPath,
      source.skillFilter
    );
  } else {
    const flatUrl = `https://data.jsdelivr.com/v1/package/npm/${encodeURIComponent(source.pkg)}@latest/flat`;
    const res = await requestUrl({ url: flatUrl, method: "GET", throw: false });
    if (res.status >= 400) {
      throw new Error(`npm package "${source.pkg}" not found (HTTP ${res.status}).`);
    }
    const json = res.json as { files?: Array<{ name?: string }> };
    const paths = (json.files ?? [])
      .map((f) => f.name)
      .filter((n): n is string => typeof n === "string");

    grouped = groupSkillPaths(
      paths,
      (p) => `https://cdn.jsdelivr.net/npm/${source.pkg}@latest/${p}`,
      undefined,
      source.skillFilter
    );
  }

  const discovered: DiscoveredRemoteSkill[] = [];
  for (const item of grouped) {
    try {
      const raw = await fetchText(item.skillMdUrl);
      const parsed = parseSkillMarkdown(item.skillMdPath, raw, item.slug);
      discovered.push({
        slug: parsed.slug,
        name: parsed.name,
        description: parsed.description,
        skillMdUrl: item.skillMdUrl,
        references: item.references
      });
    } catch {
      // Skip unreadable skill
    }
  }
  return discovered;
}

export async function installDiscoveredSkill(
  skill: DiscoveredRemoteSkill,
  store: SkillsStore
): Promise<string> {
  const skillMdContent = await fetchText(skill.skillMdUrl);
  const refs: Array<{ name: string; content: string }> = [];
  for (const ref of skill.references) {
    try {
      refs.push({ name: ref.name, content: await fetchText(ref.url) });
    } catch {
      // Skip failed optional reference
    }
  }
  return store.installSkillBundle(skill.slug, skillMdContent, refs);
}
