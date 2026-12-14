import type { GoogleGenAI } from "@google/genai";
import type { PRFile } from "./github.js";
import { TRIAGE_SYSTEM_PROMPT, buildTriageUserPrompt } from "./prompts.js";
import { TriagePayload } from "./schema.js";
import { withRetry } from "./retry.js";

export interface TriageResult {
  worthReviewing: Set<string>;
  skipped: Array<{ path: string; reason: string }>;
  usage: { input_tokens: number; output_tokens: number };
}

export async function triageFiles(
  client: GoogleGenAI,
  model: string,
  files: PRFile[],
): Promise<TriageResult> {
  if (files.length === 0) {
    return { worthReviewing: new Set(), skipped: [], usage: { input_tokens: 0, output_tokens: 0 } };
  }

  const resp = await withRetry("triage", () =>
    client.models.generateContent({
      model,
      contents: [{ role: "user", parts: [{ text: buildTriageUserPrompt(files) }] }],
      config: {
        systemInstruction: TRIAGE_SYSTEM_PROMPT,
        responseMimeType: "application/json",
        temperature: 0.1,
      },
    }),
  );

  const text = (resp.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("")
    .trim();

  const json = extractJson(text);
  const parsed = TriagePayload.safeParse(json);

  const worth = new Set<string>();
  const skipped: Array<{ path: string; reason: string }> = [];
  if (parsed.success) {
    for (const f of parsed.data.files) {
      if (f.worth_reviewing) worth.add(f.path);
      else skipped.push({ path: f.path, reason: f.reason });
    }
  } else {
    for (const f of files) worth.add(f.path);
  }

  return {
    worthReviewing: worth,
    skipped,
    usage: {
      input_tokens: resp.usageMetadata?.promptTokenCount ?? 0,
      output_tokens: resp.usageMetadata?.candidatesTokenCount ?? 0,
    },
  };
}

function extractJson(text: string): unknown {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fence ? fence[1]! : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}
