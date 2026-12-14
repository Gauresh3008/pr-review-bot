import { FunctionCallingConfigMode, type Content, type GoogleGenAI, type Part } from "@google/genai";
import { TOOL_DEFINITIONS, executeToolByName } from "./tools.js";
import { REVIEW_SYSTEM_PROMPT, buildReviewUserPrompt } from "./prompts.js";
import { Finding, FindingsPayload } from "./schema.js";
import { withRetry } from "./retry.js";

const MAX_ITERATIONS = 12;

export interface AgentResult {
  findings: Finding[];
  iterations: number;
  usage: { input_tokens: number; output_tokens: number };
  toolCalls: Array<{ name: string; input: unknown }>;
}

export async function runReviewAgent(opts: {
  client: GoogleGenAI;
  model: string;
  workspace: string;
  diff: string;
  changedFiles: string[];
}): Promise<AgentResult> {
  const { client, model, workspace, diff, changedFiles } = opts;

  const contents: Content[] = [
    { role: "user", parts: [{ text: buildReviewUserPrompt(diff, changedFiles) }] },
  ];

  const toolCalls: Array<{ name: string; input: unknown }> = [];
  let inputTokens = 0;
  let outputTokens = 0;

  for (let iter = 1; iter <= MAX_ITERATIONS; iter++) {
    const forceSubmit = iter >= MAX_ITERATIONS - 2;
    const resp = await withRetry(`agent iter ${iter}`, () =>
      client.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction: REVIEW_SYSTEM_PROMPT,
          tools: [{ functionDeclarations: TOOL_DEFINITIONS }],
          toolConfig: {
            functionCallingConfig: forceSubmit
              ? { mode: FunctionCallingConfigMode.ANY, allowedFunctionNames: ["submit_findings"] }
              : { mode: FunctionCallingConfigMode.AUTO },
          },
          temperature: 0.1,
        },
      }),
    );

    inputTokens += resp.usageMetadata?.promptTokenCount ?? 0;
    outputTokens += resp.usageMetadata?.candidatesTokenCount ?? 0;

    const parts: Part[] = resp.candidates?.[0]?.content?.parts ?? [];
    contents.push({ role: "model", parts });

    if (process.env.DEBUG_AGENT === "1") {
      const text = parts.map((p) => p.text).filter(Boolean).join(" ").slice(0, 400);
      const calls = parts
        .map((p) => (p.functionCall ? `${p.functionCall.name}(${JSON.stringify(p.functionCall.args).slice(0, 200)})` : ""))
        .filter(Boolean)
        .join(" | ");
      console.log(`[iter ${iter}] finish=${resp.candidates?.[0]?.finishReason ?? "?"} calls=${calls}${text ? ` text="${text}"` : ""}`);
    }

    const functionCalls = parts.filter((p): p is Part & { functionCall: NonNullable<Part["functionCall"]> } =>
      p.functionCall != null,
    );

    if (functionCalls.length === 0) {
      contents.push({
        role: "user",
        parts: [{ text: "You stopped without calling submit_findings. Call submit_findings now with your findings (empty array is allowed)." }],
      });
      continue;
    }

    const submit = functionCalls.find((p) => p.functionCall.name === "submit_findings");
    if (submit) {
      toolCalls.push({ name: "submit_findings", input: submit.functionCall.args });
      const parsed = FindingsPayload.safeParse(submit.functionCall.args);
      const findings = parsed.success ? parsed.data.findings : [];
      return {
        findings,
        iterations: iter,
        usage: { input_tokens: inputTokens, output_tokens: outputTokens },
        toolCalls,
      };
    }

    const responseParts: Part[] = [];
    for (const call of functionCalls) {
      const name = call.functionCall.name ?? "unknown";
      const args = (call.functionCall.args ?? {}) as Record<string, unknown>;
      toolCalls.push({ name, input: args });
      let result: string;
      try {
        result = await executeToolByName(workspace, name, args);
      } catch (e) {
        result = `error: ${(e as Error).message}`;
      }
      responseParts.push({
        functionResponse: { name, response: { output: result } },
      });
    }
    contents.push({ role: "user", parts: responseParts });
  }

  return {
    findings: [],
    iterations: MAX_ITERATIONS,
    usage: { input_tokens: inputTokens, output_tokens: outputTokens },
    toolCalls,
  };
}
