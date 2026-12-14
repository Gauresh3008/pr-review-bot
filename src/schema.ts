import { z } from "zod";

export const Severity = z.enum(["bug", "nit", "question"]);
export type Severity = z.infer<typeof Severity>;

export const Finding = z.object({
  file: z.string().min(1).describe("Repo-relative path the finding anchors to."),
  line: z.number().int().positive().describe("1-indexed line in the file."),
  severity: Severity,
  category: z
    .string()
    .max(40)
    .describe("Short kebab-case slug, e.g. 'correctness', 'error-handling'."),
  short_summary: z
    .string()
    .max(80)
    .describe("Compressed one-line label of the issue."),
  body: z
    .string()
    .min(10)
    .describe("1-3 sentences stating the defect clearly."),
  failure_scenario: z
    .string()
    .optional()
    .describe("For bugs: concrete inputs/state -> wrong output/crash."),
});
export type Finding = z.infer<typeof Finding>;

export const FindingsPayload = z.object({
  findings: z.array(Finding),
});
export type FindingsPayload = z.infer<typeof FindingsPayload>;

export const TriageDecision = z.object({
  path: z.string(),
  worth_reviewing: z.boolean(),
  reason: z.string().max(200),
});
export type TriageDecision = z.infer<typeof TriageDecision>;

export const TriagePayload = z.object({
  files: z.array(TriageDecision),
});
export type TriagePayload = z.infer<typeof TriagePayload>;
