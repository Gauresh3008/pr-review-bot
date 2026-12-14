import { Octokit } from "@octokit/rest";
import type { Finding } from "./schema.js";

export interface PRFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}

export interface PRContext {
  headSha: string;
  files: PRFile[];
  rawDiff: string;
}

export class GitHubClient {
  private octokit: Octokit;
  constructor(
    token: string,
    private owner: string,
    private repo: string,
    private prNumber: number,
  ) {
    this.octokit = new Octokit({ auth: token });
  }

  async fetchPRContext(): Promise<PRContext> {
    const { data: pr } = await this.octokit.pulls.get({
      owner: this.owner,
      repo: this.repo,
      pull_number: this.prNumber,
    });

    const files: PRFile[] = [];
    let page = 1;
    while (true) {
      const { data } = await this.octokit.pulls.listFiles({
        owner: this.owner,
        repo: this.repo,
        pull_number: this.prNumber,
        per_page: 100,
        page,
      });
      for (const f of data) {
        files.push({
          path: f.filename,
          status: f.status,
          additions: f.additions,
          deletions: f.deletions,
          patch: f.patch,
        });
      }
      if (data.length < 100) break;
      page += 1;
    }

    const { data: diff } = await this.octokit.pulls.get({
      owner: this.owner,
      repo: this.repo,
      pull_number: this.prNumber,
      mediaType: { format: "diff" },
    });

    return {
      headSha: pr.head.sha,
      files,
      rawDiff: diff as unknown as string,
    };
  }

  async postReview(headSha: string, findings: Finding[], reviewable: Set<string>): Promise<void> {
    if (findings.length === 0) {
      await this.octokit.pulls.createReview({
        owner: this.owner,
        repo: this.repo,
        pull_number: this.prNumber,
        commit_id: headSha,
        event: "COMMENT",
        body: "**PR Review Bot** — no issues found.",
      });
      return;
    }

    const comments = findings
      .filter((f) => reviewable.has(f.file))
      .map((f) => ({
        path: f.file,
        line: f.line,
        side: "RIGHT" as const,
        body: formatFindingBody(f),
      }));

    const orphaned = findings.filter((f) => !reviewable.has(f.file));
    const summary = buildReviewSummary(findings, orphaned);

    await this.octokit.pulls.createReview({
      owner: this.owner,
      repo: this.repo,
      pull_number: this.prNumber,
      commit_id: headSha,
      event: "COMMENT",
      body: summary,
      comments,
    });
  }
}

function emoji(sev: Finding["severity"]): string {
  switch (sev) {
    case "bug":
      return "🐞";
    case "nit":
      return "✏️";
    case "question":
      return "❓";
  }
}

function formatFindingBody(f: Finding): string {
  const header = `${emoji(f.severity)} **${f.severity.toUpperCase()}** · \`${f.category}\` — ${f.short_summary}`;
  const parts = [header, "", f.body];
  if (f.failure_scenario) {
    parts.push("", `_Failure scenario:_ ${f.failure_scenario}`);
  }
  return parts.join("\n");
}

function buildReviewSummary(all: Finding[], orphaned: Finding[]): string {
  const counts = { bug: 0, nit: 0, question: 0 };
  for (const f of all) counts[f.severity] += 1;
  const lines = [
    "**PR Review Bot**",
    "",
    `Findings: ${counts.bug} bug · ${counts.nit} nit · ${counts.question} question`,
  ];
  if (orphaned.length > 0) {
    lines.push("", "<details><summary>Findings outside the diff</summary>", "");
    for (const f of orphaned) {
      lines.push(`- \`${f.file}:${f.line}\` — ${emoji(f.severity)} ${f.short_summary}`);
    }
    lines.push("", "</details>");
  }
  return lines.join("\n");
}
