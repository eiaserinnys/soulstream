import { readdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { Logger } from "pino";

export type CardSweepStatus = { number: number; status: string; status_changed_at: string | Date };

const CARD_RETENTION_MS = 3 * 24 * 60 * 60_000;

export async function sweepUnitFolders(input: {
  isEnabled: () => boolean;
  workspaceDirs: string[];
  projectsRoot: string;
  fetchCards: (numbers: number[]) => Promise<CardSweepStatus[]>;
  logger: Pick<Logger, "info" | "warn">;
  now?: number;
}): Promise<void> {
  if (!input.isEnabled()) {
    input.logger.info("Unit folder sweep skipped (disabled by node runtime config)");
    return;
  }
  const roots = new Set([...input.workspaceDirs, dirname(input.projectsRoot)].map(root => resolve(root, ".local", "tmp")));
  const folders: Array<{ path: string; number: number }> = [];
  for (const root of roots) {
    try {
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.isDirectory() && /^card\d+$/.test(entry.name)) {
          folders.push({ path: join(root, entry.name), number: Number(entry.name.slice(4)) });
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") input.logger.warn({ err, root }, "Unit folder sweep root failed");
    }
  }
  const numbers = [...new Set(folders.map(folder => folder.number))];
  const cards = numbers.length ? await input.fetchCards(numbers) : [];
  const eligible = new Set(cards.filter(card =>
    (card.status === "done" || card.status === "cancelled")
      && (input.now ?? Date.now()) - new Date(card.status_changed_at).getTime() > CARD_RETENTION_MS,
  ).map(card => card.number));
  const removed: string[] = [];
  for (const folder of folders) {
    if (!eligible.has(folder.number)) continue;
    try {
      await rm(folder.path, { recursive: true, force: true });
      removed.push(folder.path);
    } catch (err) {
      input.logger.warn({ err, path: folder.path }, "Unit folder sweep removal failed");
    }
  }
  input.logger.info({ count: removed.length, paths: removed }, "Unit folder sweep removed folders");
}
