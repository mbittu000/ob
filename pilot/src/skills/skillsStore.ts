import { normalizePath, type App } from "obsidian";

export interface SkillDefinition {
  id: string;
  slug: string;
  name: string;
  description: string;
  path: string;
  folderPath?: string;
  content: string;
  referencePaths: string[];
}

export function toSkillSlug(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/\.md$/i, "")
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "skill"
  );
}

export function parseSkillMarkdown(
  path: string,
  raw: string,
  fallbackSlug?: string,
  referencePaths: string[] = []
): SkillDefinition {
  const fileName = path.split("/").pop() ?? path;
  const baseName = fileName.replace(/\.md$/i, "");
  let name = fallbackSlug || baseName;
  let description = "";
  let body = raw.trim();

  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (fmMatch) {
    const fmBlock = fmMatch[1];
    body = fmMatch[2].trim();

    for (const line of fmBlock.split(/\r?\n/)) {
      const colonIdx = line.indexOf(":");
      if (colonIdx === -1) continue;
      const key = line.slice(0, colonIdx).trim().toLowerCase();
      const val = line.slice(colonIdx + 1).trim().replace(/^["']|["']$/g, "");
      if (key === "name" && val) name = val;
      if (key === "description" && val) description = val;
    }
  }

  const slug = toSkillSlug(fallbackSlug || name);
  return {
    id: path,
    slug,
    name,
    description,
    path,
    content: body,
    referencePaths
  };
}

export function extractMentionedSkillSlugs(text: string, attachedSlugs: string[] = []): string[] {
  const found = new Set<string>(attachedSlugs.map((s) => toSkillSlug(s)));
  const regex = /(?:^|\s)#([a-zA-Z0-9_-]+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    found.add(toSkillSlug(match[1]));
  }
  return Array.from(found);
}

export async function formatSelectedSkillsPrompt(
  skills: SkillDefinition[],
  requestedSlugs: string[],
  readFile?: (path: string) => Promise<string>
): Promise<{ prompt: string; matched: SkillDefinition[] }> {
  if (requestedSlugs.length === 0) return { prompt: "", matched: [] };
  const wanted = new Set(requestedSlugs.map((s) => toSkillSlug(s)));
  const matched = skills.filter((s) => wanted.has(s.slug));
  if (matched.length === 0) return { prompt: "", matched: [] };

  const blocks: string[] = [];
  for (const s of matched) {
    const header = s.description ? `### Skill #${s.slug} (${s.description})` : `### Skill #${s.slug}`;
    let full = `${header}\n${s.content}`;
    if (readFile && s.referencePaths.length > 0) {
      for (const refPath of s.referencePaths.slice(0, 4)) {
        try {
          const refText = await readFile(refPath);
          const refName = refPath.split("/").pop() ?? refPath;
          full += `\n\n#### Reference: ${refName}\n${refText.slice(0, 4000)}`;
        } catch {
          // Skip unreadable reference file
        }
      }
    }
    blocks.push(full);
  }

  return {
    prompt: `Explicitly Invoked Skills (follow these instructions for this request):\n\n${blocks.join("\n\n")}`,
    matched
  };
}

export class SkillsStore {
  constructor(
    private readonly app: App,
    private readonly getFolder: () => string
  ) {}

  private folderPath(): string {
    return normalizePath(this.getFolder().trim() || ".obsidian-pilot/skills");
  }

  private async ensureDir(dirPath: string): Promise<void> {
    const parts = normalizePath(dirPath).split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (!(await this.app.vault.adapter.exists(current))) {
        await this.app.vault.adapter.mkdir(current);
      }
    }
  }

  async listSkills(): Promise<SkillDefinition[]> {
    const folder = this.folderPath();
    if (!(await this.app.vault.adapter.exists(folder))) {
      return [];
    }

    const listed = await this.app.vault.adapter.list(folder);
    const skills: SkillDefinition[] = [];

    // 1. Flat *.md files directly inside skillsFolder
    for (const filePath of listed.files) {
      if (!filePath.toLowerCase().endsWith(".md")) continue;
      try {
        const raw = await this.app.vault.adapter.read(filePath);
        skills.push(parseSkillMarkdown(filePath, raw));
      } catch {
        // Skip unreadable skill
      }
    }

    // 2. Folder-based skills (<skillsFolder>/<slug>/SKILL.md + references/*.md)
    for (const subFolder of listed.folders) {
      const slug = subFolder.split("/").pop() ?? "";
      const skillFilePath = `${subFolder}/SKILL.md`;
      if (!(await this.app.vault.adapter.exists(skillFilePath))) continue;
      try {
        const raw = await this.app.vault.adapter.read(skillFilePath);
        const refDir = `${subFolder}/references`;
        const refPaths: string[] = [];
        if (await this.app.vault.adapter.exists(refDir)) {
          const refListed = await this.app.vault.adapter.list(refDir);
          for (const rf of refListed.files) {
            if (rf.toLowerCase().endsWith(".md")) refPaths.push(rf);
          }
        }
        const parsed = parseSkillMarkdown(skillFilePath, raw, slug, refPaths);
        parsed.folderPath = subFolder;
        skills.push(parsed);
      } catch {
        // Skip unreadable skill
      }
    }

    return skills.sort((a, b) => a.slug.localeCompare(b.slug));
  }

  async saveSkill(name: string, description: string, body: string): Promise<string> {
    const folder = this.folderPath();
    await this.ensureDir(folder);
    const slug = toSkillSlug(name);
    const filePath = `${folder}/${slug}.md`;
    const md = [
      "---",
      `name: "${slug}"`,
      `description: "${description.trim().replace(/"/g, '\\"')}"`,
      "---",
      "",
      body.trim(),
      ""
    ].join("\n");
    await this.app.vault.adapter.write(filePath, md);
    return filePath;
  }

  async installSkillBundle(
    slug: string,
    skillMdContent: string,
    references: Array<{ name: string; content: string }>
  ): Promise<string> {
    const safeSlug = toSkillSlug(slug);
    const skillDir = `${this.folderPath()}/${safeSlug}`;
    await this.ensureDir(skillDir);

    const skillPath = `${skillDir}/SKILL.md`;
    await this.app.vault.adapter.write(skillPath, skillMdContent);

    if (references.length > 0) {
      const refDir = `${skillDir}/references`;
      await this.ensureDir(refDir);
      for (const ref of references) {
        const safeRefName = ref.name.replace(/[^a-zA-Z0-9._-]/g, "_");
        await this.app.vault.adapter.write(`${refDir}/${safeRefName}`, ref.content);
      }
    }
    return skillPath;
  }

  async deleteSkill(skill: SkillDefinition): Promise<void> {
    if (skill.folderPath && (await this.app.vault.adapter.exists(skill.folderPath))) {
      await this.app.vault.adapter.rmdir(skill.folderPath, true);
      return;
    }
    if (await this.app.vault.adapter.exists(skill.path)) {
      await this.app.vault.adapter.remove(skill.path);
    }
  }
}
