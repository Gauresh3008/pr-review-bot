# Eval harness

Measures how well the reviewer catches real bugs in historical PRs.

## Build the dataset

1. Pick 20–50 merged PRs from a public repo you know (e.g. one you contribute to, or a well-documented library).
2. Prefer PRs that:
   - fixed a real bug (the previous PR that introduced it is a great candidate)
   - had a follow-up revert or hotfix
   - had review comments on real defects that got merged
3. For each entry in `dataset.json`, fill:
   - `repo`: `owner/name`
   - `pr_number`: the PR number
   - `head_sha`: the PR's head commit SHA
   - `ground_truth`: the real defects, each with `file`, `line`, `category`, `note`

A finding counts as a match if it lands in the same file within ±5 lines of a ground-truth entry.

## Run

```bash
export GOOGLE_API_KEY=...
export GITHUB_TOKEN=...
npm run eval
```

Writes `evals/output/report.json` and prints recall / precision.

## What to compare

Run the eval twice and put the delta in your README/resume:

- Before vs after triage: recall should hold, token cost drops sharply
- Flash vs Pro on the review step: quality vs cost per PR
- With vs without `grep`/`read_file` tools: measures whether context lookup improves precision
