import * as core from "@actions/core";

export interface Config {
  googleApiKey: string;
  githubToken: string;
  reviewModel: string;
  triageModel: string;
  maxFindings: number;
  repoOwner: string;
  repoName: string;
  prNumber: number;
  workspace: string;
}

function env(key: string): string | undefined {
  const v = process.env[key];
  return v && v.length > 0 ? v : undefined;
}

export function loadConfig(): Config {
  const runningInAction = env("GITHUB_ACTIONS") === "true";

  const googleApiKey =
    (runningInAction ? core.getInput("google-api-key") : undefined) ||
    env("GOOGLE_API_KEY") ||
    env("GEMINI_API_KEY") ||
    "";
  if (!googleApiKey) {
    throw new Error("GOOGLE_API_KEY (or input 'google-api-key') is required.");
  }

  const githubToken =
    (runningInAction ? core.getInput("github-token") : undefined) ||
    env("GITHUB_TOKEN") ||
    "";
  if (!githubToken) {
    throw new Error("GITHUB_TOKEN (or input 'github-token') is required.");
  }

  const reviewModel =
    (runningInAction ? core.getInput("review-model") : undefined) ||
    env("REVIEW_MODEL") ||
    "gemini-3.5-flash-lite";

  const triageModel =
    (runningInAction ? core.getInput("triage-model") : undefined) ||
    env("TRIAGE_MODEL") ||
    "gemini-3.5-flash-lite";

  const maxFindingsRaw =
    (runningInAction ? core.getInput("max-findings") : undefined) ||
    env("MAX_FINDINGS") ||
    "15";
  const maxFindings = Math.max(1, parseInt(maxFindingsRaw, 10) || 15);

  const repoFull = env("GITHUB_REPOSITORY") || "";
  const [owner, name] = repoFull.split("/");
  if (!owner || !name) {
    throw new Error("GITHUB_REPOSITORY must be set to 'owner/repo'.");
  }

  const prNumber = resolvePrNumber();
  const workspace = env("GITHUB_WORKSPACE") || process.cwd();

  return {
    googleApiKey,
    githubToken,
    reviewModel,
    triageModel,
    maxFindings,
    repoOwner: owner,
    repoName: name,
    prNumber,
    workspace,
  };
}

function resolvePrNumber(): number {
  const fromEnv = env("PR_NUMBER");
  if (fromEnv) return parseInt(fromEnv, 10);

  const eventPath = env("GITHUB_EVENT_PATH");
  if (eventPath) {
    try {
      const payload = JSON.parse(require("node:fs").readFileSync(eventPath, "utf8"));
      const n = payload?.pull_request?.number ?? payload?.number;
      if (typeof n === "number") return n;
    } catch {
      /* fall through */
    }
  }
  throw new Error("Could not determine PR number. Set PR_NUMBER or run on a pull_request event.");
}
