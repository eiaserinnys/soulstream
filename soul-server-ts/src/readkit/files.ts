import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import type { OutputSection } from "./output.js";

export interface SliceRequest { path: string; start?: number; end?: number }

function fileLines(content: string): string[] {
  const lines = content.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function readSlice(request: SliceRequest): Promise<OutputSection> {
  const start = request.start ?? 1;
  const end = request.end ?? start + 199;
  const resume = `${request.path} lines ${start}-${end}`;
  try {
    if (end < start) throw new Error("end must be at least start");
    const lines = fileLines(await readFile(request.path, "utf8"));
    return {
      heading: `${request.path} lines ${start}-${Math.min(end, lines.length)}:`, resume,
      lines: [
        ...lines.slice(start - 1, end).map((line, index) => ({
          text: `${start + index}:${line}`, resume: `${request.path} lines ${start + index}-${end}`,
        })),
        ...(request.end === undefined && lines.length > end ? [{
          text: `More lines remain: ${request.path} lines ${end + 1}-${lines.length}`,
          resume: `${request.path} lines ${end + 1}-${lines.length}`,
        }] : []),
      ],
    };
  } catch (error) {
    return { heading: `${request.path} error: ${message(error)}`, resume, lines: [] };
  }
}

interface SymbolLine { label: string; start: number; end: number }

function outline(lines: string[], extension: string): SymbolLine[] {
  const result: SymbolLine[] = [];
  const markdown = [".md", ".mdx", ".markdown"].includes(extension);
  const python = extension === ".py";
  const braces = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".go", ".rs"].includes(extension);
  if (!markdown && !python && !braces) return result;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const match = markdown
      ? /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
      : python
        ? /^(\s*)(?:async\s+)?(?:def|class)\s+[\w]+\b.*:/.exec(line)
        : /^\s*(?:(?:export|default|declare|async|pub(?:\([^)]*\))?|unsafe|abstract)\s+)*(?:(?:function|class|interface|enum|type|struct|trait|impl|fn)\s+[\w$]+|func\s+(?:\([^)]*\)\s*)?\w+|(?:const|let)\s+[\w$]+\s*=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)(?:\s*:\s*[^=]+)?\s*=>)/.exec(line);
    if (!match) continue;
    let end = lines.length;
    if (markdown) {
      const level = match[1]!.length;
      for (let next = index + 1; next < lines.length; next++) {
        const heading = /^(#{1,6})\s+/.exec(lines[next] ?? "");
        if (heading && heading[1]!.length <= level) { end = next; break; }
      }
    } else if (python) {
      const indentation = match[1]!.length;
      for (let next = index + 1; next < lines.length; next++) {
        const candidate = lines[next] ?? "";
        if (candidate.trim() && !candidate.trimStart().startsWith("#") && candidate.length - candidate.trimStart().length <= indentation) {
          end = next; break;
        }
      }
    } else {
      let depth = 0;
      let opened = false;
      for (let next = index; next < lines.length; next++) {
        const current = lines[next] ?? "";
        for (const char of current) {
          if (char === "{") { depth++; opened = true; }
          if (char === "}") depth--;
        }
        if (opened && depth <= 0) { end = next + 1; break; }
        if (!opened && current.trimEnd().endsWith(";")) { end = next + 1; break; }
      }
    }
    result.push({ label: line.trim(), start: index + 1, end });
  }
  return result;
}

export async function quickOutline(path: string): Promise<OutputSection> {
  const resume = `${path} outline`;
  try {
    const lines = fileLines(await readFile(path, "utf8"));
    return {
      heading: `${path}: ${lines.length} lines`, resume,
      lines: outline(lines, extname(path).toLowerCase()).map(symbol => ({
        text: `${symbol.label} (${symbol.start}-${symbol.end})`,
        resume: `${path} lines ${symbol.start}-${symbol.end}`,
      })),
    };
  } catch (error) {
    return { heading: `${path} error: ${message(error)}`, resume, lines: [] };
  }
}
