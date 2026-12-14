import * as fs from "node:fs/promises";
import * as path from "node:path";
import { minimatch } from "minimatch";
import { Type, type FunctionDeclaration } from "@google/genai";

export const TOOL_DEFINITIONS: FunctionDeclaration[] = [
  {
    name: "read_file",
    description:
      "Read a file in the checked-out PR head. Returns at most 400 lines. Use start_line/end_line to window large files.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: "Repo-relative path." },
        start_line: { type: Type.INTEGER },
        end_line: { type: Type.INTEGER },
      },
      required: ["path"],
    },
  },
  {
    name: "grep",
    description:
      "Search the repo for a JavaScript regex. Returns up to 100 matching lines as 'path:line:content'.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        pattern: { type: Type.STRING },
        glob: { type: Type.STRING, description: "Optional glob to limit files, e.g. '**/*.ts'." },
      },
      required: ["pattern"],
    },
  },
  {
    name: "list_files",
    description: "List repo-relative file paths, optionally filtered by glob. Returns up to 500 paths.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        glob: { type: Type.STRING },
      },
    },
  },
  {
    name: "submit_findings",
    description:
      "Call exactly once as your final step with the findings array. Pass an empty array when you found nothing worth reporting.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        findings: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              file: { type: Type.STRING },
              line: { type: Type.INTEGER },
              severity: { type: Type.STRING, enum: ["bug", "nit", "question"] },
              category: { type: Type.STRING },
              short_summary: { type: Type.STRING },
              body: { type: Type.STRING },
              failure_scenario: { type: Type.STRING },
            },
            required: ["file", "line", "severity", "category", "short_summary", "body"],
          },
        },
      },
      required: ["findings"],
    },
  },
];

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "out",
  "coverage",
  ".turbo",
  ".cache",
  "vendor",
  "target",
]);

function safeJoin(root: string, rel: string): string {
  const resolved = path.resolve(root, rel);
  const normRoot = path.resolve(root);
  if (resolved !== normRoot && !resolved.startsWith(normRoot + path.sep)) {
    throw new Error(`Path escapes repo root: ${rel}`);
  }
  return resolved;
}

export async function readFileTool(
  root: string,
  args: { path: string; start_line?: number; end_line?: number },
): Promise<string> {
  const abs = safeJoin(root, args.path);
  const content = await fs.readFile(abs, "utf8");
  const lines = content.split(/\r?\n/);
  const start = Math.max(1, args.start_line ?? 1);
  const end = Math.min(lines.length, args.end_line ?? start + 400 - 1);
  const windowed = lines.slice(start - 1, end);
  if (windowed.length >= 400) {
    return `(showing lines ${start}-${end}, truncated at 400)\n${windowed.map((l, i) => `${start + i}: ${l}`).join("\n")}`;
  }
  return `${args.path} lines ${start}-${end}:\n${windowed.map((l, i) => `${start + i}: ${l}`).join("\n")}`;
}

export async function listFilesTool(
  root: string,
  args: { glob?: string },
): Promise<string> {
  const results: string[] = [];
  const glob = args.glob;
  async function walk(dir: string, rel: string) {
    if (results.length >= 500) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= 500) return;
      if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      const nextAbs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(nextAbs, nextRel);
      } else if (entry.isFile()) {
        if (!glob || minimatch(nextRel, glob)) results.push(nextRel);
      }
    }
  }
  await walk(root, "");
  return results.slice(0, 500).join("\n") || "(no files matched)";
}

export async function grepTool(
  root: string,
  args: { pattern: string; glob?: string },
): Promise<string> {
  let re: RegExp;
  try {
    re = new RegExp(args.pattern);
  } catch (e) {
    return `invalid regex: ${(e as Error).message}`;
  }
  const paths = (await listFilesTool(root, { glob: args.glob })).split("\n");
  const matches: string[] = [];
  for (const rel of paths) {
    if (matches.length >= 100) break;
    if (!rel || rel.startsWith("(")) continue;
    let content: string;
    try {
      content = await fs.readFile(safeJoin(root, rel), "utf8");
    } catch {
      continue;
    }
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (matches.length >= 100) break;
      const line = lines[i] ?? "";
      if (re.test(line)) {
        matches.push(`${rel}:${i + 1}:${line.slice(0, 200)}`);
      }
    }
  }
  return matches.join("\n") || "(no matches)";
}

export async function executeToolByName(
  workspace: string,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  switch (name) {
    case "read_file":
      return readFileTool(workspace, {
        path: String(args.path ?? ""),
        start_line: typeof args.start_line === "number" ? args.start_line : undefined,
        end_line: typeof args.end_line === "number" ? args.end_line : undefined,
      });
    case "grep":
      return grepTool(workspace, {
        pattern: String(args.pattern ?? ""),
        glob: typeof args.glob === "string" ? args.glob : undefined,
      });
    case "list_files":
      return listFilesTool(workspace, {
        glob: typeof args.glob === "string" ? args.glob : undefined,
      });
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
