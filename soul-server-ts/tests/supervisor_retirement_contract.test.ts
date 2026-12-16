import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const retiredSurfaceRoots = [
  "soul-server-ts/src",
  "orch-server-ts/src",
  "packages/wire-schema/src",
  "packages/wire-schema/generated",
  "unified-dashboard/client",
  ".env.soul-server-ts.example",
];

function listFiles(relativePath: string): string[] {
  const absolutePath = path.join(repositoryRoot, relativePath);
  const stats = lstatSync(absolutePath);
  if (stats.isFile()) return [relativePath];
  if (!stats.isDirectory()) return [];

  return readdirSync(absolutePath, { withFileTypes: true }).flatMap((entry) => {
    const childPath = path.join(relativePath, entry.name);
    if (entry.isDirectory()) return listFiles(childPath);
    return entry.isFile() ? [childPath] : [];
  });
}

function hasRetiredSupervisorIdentifier(line: string): boolean {
  const withoutStatus = line.replace(/\b(?:s_)?supervisor_review\b|\bsupervisorReview\b/g, "");
  const withoutReviewer = withoutStatus
    .replace(/reviewer:z\.enum\(\["user","supervisor"\]\)/g, "reviewer")
    .replace(/reviewer\?:\s*(['"])user\1\s*\|\s*(['"])supervisor\2/g, "reviewer")
    .replace(/\breviewer:\s*(['"])supervisor\1/g, "reviewer")
    .replace(/reviewer\s*===\s*(['"])supervisor\1/g, "reviewer");
  return /supervisor/i.test(withoutReviewer);
}

function findSupervisorMatches(relativePath: string): string[] {
  return readFileSync(path.join(repositoryRoot, relativePath), "utf8")
    .split(/\r?\n/)
    .flatMap((line, index) =>
      hasRetiredSupervisorIdentifier(line) ? [`${relativePath}:${index + 1}:${line}`] : [],
    );
}

describe("retired runtime surface", () => {
  it("only exempts the card review status and reviewer value", () => {
    expect(hasRetiredSupervisorIdentifier("status = 'supervisor_review'")).toBe(false);
    expect(hasRetiredSupervisorIdentifier("reviewer === 'supervisor'")).toBe(false);
    expect(hasRetiredSupervisorIdentifier('reviewer: "supervisor"')).toBe(false);
    expect(hasRetiredSupervisorIdentifier('reviewer: "supervisor", owner: "supervisor"')).toBe(true);
    expect(hasRetiredSupervisorIdentifier("supervisor_epoch")).toBe(true);
    expect(hasRetiredSupervisorIdentifier("supervisor_review_cache")).toBe(true);
    expect(hasRetiredSupervisorIdentifier("startSupervisor()")).toBe(true);
    expect(hasRetiredSupervisorIdentifier("status = 'supervisor_review'; startSupervisor()")).toBe(true);
    expect(hasRetiredSupervisorIdentifier("reviewer === 'supervisor'; legacy = 'supervisor'")).toBe(true);
  });
  it("contains no supervisor subsystem identifiers", () => {
    const forbiddenMatches = retiredSurfaceRoots
      .flatMap(listFiles)
      .flatMap(findSupervisorMatches)
      .filter((line) => !line.endsWith('migrationId: "053_retire_supervisor.sql",'));
    expect(forbiddenMatches).toEqual([]);
  });
});
