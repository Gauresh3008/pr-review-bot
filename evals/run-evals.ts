import * as fs from "node:fs/promises";
import * as path from "node:path";
import { execSync } from "node:child_process";
import { GoogleGenAI } from "@google/genai";
import { GitHubClient } from "../src/github.js";
import { triageFiles } from "../src/router.js";
import { runReviewAgent } from "../src/agent.js";
import type { Finding } from "../src/schema.js";

interface GroundTruthFinding {
  file: string;
  line: number;
  category: string;
  note: string;
}

interface Entry {
  id: string;
  repo: string;
  pr_number: number;
  head_sha: string;
  ground_truth: GroundTruthFinding[];
}

interface Dataset {
  entries: Entry[];
}

interface Report {
  entry_id: string;
  matched: number;
  missed: number;
  extra: number;
  findings: Finding[];
  truth: GroundTruthFinding[];
}

const WORKSPACE_ROOT = path.resolve("evals/output/workspaces");
const REPORTS_PATH = path.resolve("evals/output/report.json");

async function main() {
  const apiKey = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
  const ghToken = process.env.GITHUB_TOKEN;
  if (!apiKey || !ghToken) {
    throw new Error("Set GOOGLE_API_KEY and GITHUB_TOKEN to run evals.");
  }

  const dataset: Dataset = JSON.parse(await fs.readFile("evals/dataset.json", "utf8"));
  const genai = new GoogleGenAI({ apiKey });
  await fs.mkdir(WORKSPACE_ROOT, { recursive: true });

  const reports: Report[] = [];
  for (const entry of dataset.entries) {
    if (entry.head_sha.startsWith("REPLACE")) {
      console.log(`[skip] ${entry.id} has a placeholder head_sha`);
      continue;
    }
    console.log(`\n[run] ${entry.id} ${entry.repo}#${entry.pr_number}`);
    try {
      const report = await runOne(genai, ghToken, entry);
      reports.push(report);
      console.log(`  matched=${report.matched} missed=${report.missed} extra=${report.extra}`);
    } catch (e) {
      console.error(`  failed: ${(e as Error).message}`);
    }
  }

  await fs.mkdir(path.dirname(REPORTS_PATH), { recursive: true });
  await fs.writeFile(REPORTS_PATH, JSON.stringify(reports, null, 2));

  const totals = reports.reduce(
    (acc, r) => ({
      matched: acc.matched + r.matched,
      missed: acc.missed + r.missed,
      extra: acc.extra + r.extra,
    }),
    { matched: 0, missed: 0, extra: 0 },
  );
  const recall = totals.matched / Math.max(1, totals.matched + totals.missed);
  const precision = totals.matched / Math.max(1, totals.matched + totals.extra);
  console.log(`\n== summary ==`);
  console.log(`  recall    ${(recall * 100).toFixed(1)}%`);
  console.log(`  precision ${(precision * 100).toFixed(1)}%`);
  console.log(`  report    ${REPORTS_PATH}`);
}

async function runOne(
  genai: GoogleGenAI,
  ghToken: string,
  entry: Entry,
): Promise<Report> {
  const [owner, name] = entry.repo.split("/");
  if (!owner || !name) throw new Error(`Bad repo: ${entry.repo}`);

  const workspace = path.join(WORKSPACE_ROOT, entry.id);
  if (!(await exists(workspace))) {
    await fs.mkdir(workspace, { recursive: true });
    execSync(`git clone --quiet https://github.com/${owner}/${name}.git "${workspace}"`, {
      stdio: "inherit",
    });
  }
  execSync(`git -C "${workspace}" fetch --quiet origin ${entry.head_sha}`, { stdio: "inherit" });
  execSync(`git -C "${workspace}" checkout --quiet ${entry.head_sha}`, { stdio: "inherit" });

  const github = new GitHubClient(ghToken, owner, name, entry.pr_number);
  const ctx = await github.fetchPRContext();

  const triage = await triageFiles(genai, "gemini-2.5-flash", ctx.files);
  const reviewable = ctx.files.filter((f) => triage.worthReviewing.has(f.path));

  const diff = reviewable
    .map((f) => (f.patch ? `--- ${f.path} ---\n${f.patch}` : ""))
    .filter(Boolean)
    .join("\n\n");

  const agent = await runReviewAgent({
    client: genai,
    model: "gemini-2.5-flash",
    workspace,
    diff,
    changedFiles: reviewable.map((f) => f.path),
  });

  return scoreFindings(entry, agent.findings);
}

function scoreFindings(entry: Entry, findings: Finding[]): Report {
  const matchedTruth = new Set<number>();
  const matchedFinding = new Set<number>();
  for (let i = 0; i < findings.length; i++) {
    const f = findings[i]!;
    for (let j = 0; j < entry.ground_truth.length; j++) {
      if (matchedTruth.has(j)) continue;
      const g = entry.ground_truth[j]!;
      if (f.file === g.file && Math.abs(f.line - g.line) <= 5) {
        matchedTruth.add(j);
        matchedFinding.add(i);
        break;
      }
    }
  }
  return {
    entry_id: entry.id,
    matched: matchedTruth.size,
    missed: entry.ground_truth.length - matchedTruth.size,
    extra: findings.length - matchedFinding.size,
    findings,
    truth: entry.ground_truth,
  };
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
