# PR Review Bot

An LLM-powered GitHub Action that reviews pull requests with an agent loop, posts inline comments with severity, and ships with an eval harness. Powered by Google Gemini (free tier friendly).

## What it does

1. **Triage** (Gemini Flash): classifies which changed files are worth a deep review and skips lock files, generated code, pure formatting, trivial renames.
2. **Review** (Gemini Flash, agent loop): for each reviewable file, an agent calls `read_file`, `grep`, and `list_files` to gather context, then emits structured findings via a `submit_findings` function call.
3. **Post**: findings are posted as inline PR review comments with severity (`bug` / `nit` / `question`) and a one-line summary review comment.

## Why it exists

Hiring-signal project for a GenAI engineer resume. Demonstrates:

- **Agent + tool use** — real tool loop with path-sandboxed file access
- **Structured output** — typed `Finding[]` enforced by a function-call schema (not fragile JSON parsing)
- **Multi-model routing** — cheap triage model before deep-review model
- **Evals** — recall/precision against a hand-labeled set of historical PRs
- **Prompt-injection awareness** — diff content is treated as untrusted data
- **Observability** — token usage, iterations, and tool calls logged per run

## Usage (as a GitHub Action on your repo)

Add `.github/workflows/review.yml`:

```yaml
name: PR Review Bot
on:
  pull_request:
    types: [opened, synchronize, reopened]
permissions:
  contents: read
  pull-requests: write
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { ref: ${{ github.event.pull_request.head.sha }}, fetch-depth: 0 }
      - uses: <your-username>/pr-review-bot@v1
        with:
          google-api-key: ${{ secrets.GOOGLE_API_KEY }}
```

Then add `GOOGLE_API_KEY` as a repo secret. Get a free key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey).

## Local dev

```bash
npm install
cp .env.example .env    # fill in GOOGLE_API_KEY, GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER
npm run typecheck
npm run dev             # runs against the PR in .env
```

`npm run dev` reads the PR from GitHub but reads file contents from the current working directory. Point your shell at a local clone of the repo that's checked out to the PR's head SHA.

## Build for distribution

```bash
npm run build           # bundles src/index.ts -> dist/index.js via ncc
git add dist && git commit -m "build"
```

GitHub Actions run `dist/index.js` directly, so the `dist` folder must be committed when you publish the Action.

## Eval harness

See [evals/README.md](evals/README.md). Curate 20–50 historical PRs with ground-truth findings, then:

```bash
npm run eval
```

Scores recall (how many real bugs were caught) and precision (how many findings were real). Use the deltas when comparing prompt or routing changes.

## Architecture

```
PR event
   │
   ▼
┌──────────┐    ┌──────────────┐   ┌─────────────────────────────┐   ┌──────────────┐
│ listFiles│ →  │ Triage       │ → │ Agent loop                  │ → │ Post review  │
│ (diff)   │    │ (Gemini Flash│   │  tools: read_file, grep,    │   │ (inline      │
│          │    │  JSON mode)  │   │         list_files          │   │  comments +  │
│          │    │              │   │  final: submit_findings     │   │  summary)    │
└──────────┘    └──────────────┘   └─────────────────────────────┘   └──────────────┘
```

## Layout

```
src/
  index.ts     entrypoint (Action + local)
  config.ts    typed env/input loading
  github.ts    Octokit wrapper + review posting
  router.ts    Triage model (Gemini + JSON response mode)
  agent.ts     Review agent loop (Gemini function calling)
  tools.ts     tool defs + path-sandboxed executors
  prompts.ts   system + user prompts
  schema.ts    zod schemas for findings
evals/
  dataset.json     hand-labeled historical PRs
  run-evals.ts     replays each PR and scores vs ground truth
  README.md
action.yml           Action metadata
.github/workflows/   example workflow to install on your own repo
```

## License

MIT
