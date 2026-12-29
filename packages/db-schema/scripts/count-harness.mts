import { appendFileSync } from "node:fs";

export function countHarness(kind: string) {
  const file = process.env.SOUL_PG_COUNT_FILE;
  if (!file) return;
  try {
    appendFileSync(file, kind + "\n", { mode: 0o600 });
  } catch {
    console.warn("PG harness count unavailable");
  }
}
