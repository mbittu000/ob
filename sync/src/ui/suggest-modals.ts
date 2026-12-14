import { App, FuzzySuggestModal } from "obsidian";
import { GitHubBranchSummary, GitHubRepoSummary } from "../github/client";

export class RepoSuggestModal extends FuzzySuggestModal<GitHubRepoSummary> {
  private repos: GitHubRepoSummary[];
  private onPick: (repo: GitHubRepoSummary) => void;

  constructor(
    app: App,
    repos: GitHubRepoSummary[],
    onPick: (repo: GitHubRepoSummary) => void
  ) {
    super(app);
    this.repos = repos;
    this.onPick = onPick;
    this.setPlaceholder("Search your GitHub repositories...");
  }

  getItems(): GitHubRepoSummary[] {
    return this.repos;
  }

  getItemText(item: GitHubRepoSummary): string {
    const vis = item.private ? "private" : "public";
    return `${item.full_name} (${vis}, default: ${item.default_branch})`;
  }

  onChooseItem(item: GitHubRepoSummary): void {
    this.onPick(item);
  }
}

export class BranchSuggestModal extends FuzzySuggestModal<GitHubBranchSummary> {
  private branches: GitHubBranchSummary[];
  private onPick: (branch: GitHubBranchSummary) => void;

  constructor(
    app: App,
    branches: GitHubBranchSummary[],
    onPick: (branch: GitHubBranchSummary) => void
  ) {
    super(app);
    this.branches = branches;
    this.onPick = onPick;
    this.setPlaceholder("Search branches in this repository...");
  }

  getItems(): GitHubBranchSummary[] {
    return this.branches;
  }

  getItemText(item: GitHubBranchSummary): string {
    return item.name;
  }

  onChooseItem(item: GitHubBranchSummary): void {
    this.onPick(item);
  }
}
