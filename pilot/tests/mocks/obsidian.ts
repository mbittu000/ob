export function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, "");
}

export class TFile {
  path = "";
  basename = "";
  extension = "md";
  stat = { size: 0, mtime: 0 };
}

export class TFolder {
  path = "";
}

export async function requestUrl(): Promise<{ status: number; text: string; json: unknown }> {
  return { status: 200, text: "{}", json: {} };
}

export class Component {
  load(): void {}
  unload(): void {}
}

export const MarkdownRenderer = {
  render: async (): Promise<void> => {}
};

export function setIcon(): void {}
