import * as core from "@actions/core";
import { GoogleGenAI } from "@google/genai";
import { loadConfig } from "./config.js";
import { GitHubClient } from "./github.js";
import { triageFiles } from "./router.js";
import { runReviewAgent } from "./agent.js";
import type { Finding } from "./schema.js";

async function main(): Promise<void> {
  const cfg = loadConfig();
  const genai = new GoogleGenAI({ apiKey: cfg.googleApiKey });
  const github = new GitHubClient(cfg.githubToken, cfg.repoOwner, cfg.repoName, cfg.prNumber);

  log(`Fetching PR #${cfg.prNumber} from ${cfg.repoOwner}/${cfg.repoName}`);
  const ctx = await github.fetchPRContext();
  log(`Head: ${ctx.headSha.slice(0, 7)} · ${ctx.files.length} changed files`);

  const triage = await triageFiles(genai, cfg.triageModel, ctx.files);
  log(
    `Triage: review ${triage.worthReviewing.size}, skip ${triage.skipped.length} ` +
      `(${triage.usage.input_tokens} in / ${triage.usage.output_tokens} out)`,
  );

  const reviewableFiles = ctx.files.filter((f) => triage.worthReviewing.has(f.path));
  if (reviewableFiles.length === 0) {
    log("Nothing to review after triage; posting empty review.");
    await github.postReview(ctx.headSha, [], new Set());
    return;
  }

  const trimmedDiff = reviewableFiles
    .map((f) => (f.patch ? `--- ${f.path} (${f.status}) ---\n${f.patch}` : ""))
    .filter(Boolean)
    .join("\n\n");

  const agent = await runReviewAgent({
    client: genai,
    model: cfg.reviewModel,
    workspace: cfg.workspace,
    diff: trimmedDiff || ctx.rawDiff,
    changedFiles: reviewableFiles.map((f) => f.path),
  });

  log(
    `Agent: ${agent.findings.length} findings in ${agent.iterations} iterations ` +
      `(${agent.usage.input_tokens} in / ${agent.usage.output_tokens} out, ` +
      `${agent.toolCalls.length} tool calls)`,
  );

  const capped: Finding[] = agent.findings
    .slice()
    .sort((a, b) => sevRank(a.severity) - sevRank(b.severity))
    .slice(0, cfg.maxFindings);

  const reviewablePaths = new Set(reviewableFiles.map((f) => f.path));
  await github.postReview(ctx.headSha, capped, reviewablePaths);
  log(`Posted review with ${capped.length} findings.`);
}

function sevRank(s: Finding["severity"]): number {
  return s === "bug" ? 0 : s === "question" ? 1 : 2;
}

function log(msg: string): void {
  if (process.env.GITHUB_ACTIONS === "true") core.info(msg);
  else console.log(msg);
}

main().catch((err) => {
  const msg = err instanceof Error ? err.stack || err.message : String(err);
  if (process.env.GITHUB_ACTIONS === "true") core.setFailed(msg);
  else console.error(msg);
  process.exit(1);
});
