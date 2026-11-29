import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { OutputSection } from "./output.js";

export interface SearchRequest {
  pattern: string;
  path?: string;
  glob?: string;
  fixed_string?: boolean;
  ignore_case?: boolean;
  limit?: number;
}

export async function batchSearch(request: SearchRequest, rg = "rg"): Promise<OutputSection> {
  const path = request.path ?? ".";
  const limit = request.limit ?? 50;
  const resume = `search ${JSON.stringify(request.pattern)} in ${path}`;
  const args = ["--no-config", "--max-filesize", "2M", "--line-number", "--with-filename", "--color", "never"];
  if (request.glob) args.push("--glob", request.glob);
  if (request.fixed_string) args.push("--fixed-strings");
  if (request.ignore_case) args.push("--ignore-case");
  args.push("--", request.pattern, path);
  return await new Promise(resolve => {
    const child = spawn(rg, args, { stdio: ["ignore", "pipe", "pipe"] });
    const lines: string[] = [];
    let stderr = "";
    let failure: string | undefined;
    let truncated = false;
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (data: string) => { stderr += data; });
    child.on("error", error => { failure = error.message; });
    const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
    reader.on("line", line => {
      if (lines.length < limit) lines.push(line);
      else { truncated = true; child.kill(); reader.close(); }
    });
    child.on("close", code => {
      const error = failure ?? (!truncated && code !== 0 && code !== 1 ? stderr.trim() || `rg exited with ${code}` : undefined);
      resolve({
        heading: `${resume}${error ? ` error: ${error}` : ":"}`,
        resume,
        lines: [
          ...lines.map(text => {
            const match = /^(.*?):(\d+):/.exec(text);
            return { text, resume: match ? `${match[1]} from line ${match[2]}; ${resume}` : resume };
          }),
          ...(truncated ? [{ text: `More matches remain; narrow ${resume} with path or glob.`, resume }] : []),
        ],
      });
    });
  });
}
