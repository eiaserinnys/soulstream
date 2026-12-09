import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  collectTypeScriptFiles,
  findBarrierSlotViolations,
} from "../helpers/source_guards.js";

const SRC_ROOT = fileURLToPath(new URL("../../src", import.meta.url));
const BARRIER_MODULE = "task/state/node_barrier_assignment.ts";

describe("node barrier static guard", () => {
  it("lets only the barrier module write the two barrier slots", () => {
    const offenders: Record<string, string[]> = {};
    for (const path of collectTypeScriptFiles(SRC_ROOT)) {
      const name = relative(SRC_ROOT, path);
      if (name === BARRIER_MODULE) continue;
      const found = findBarrierSlotViolations(readFileSync(path, "utf8"), path);
      if (found.length > 0) offenders[name] = found.map((item) => `${item.line} ${item.kind}`);
    }
    expect(offenders).toEqual({});
  });

  it("catches a mutable form declared outside the module", () => {
    expect(findBarrierSlotViolations(
      "interface Slot { interruptRequest?: Promise<boolean>; }",
    )).toHaveLength(1);
    expect(findBarrierSlotViolations(
      "type Slot = { interruptBarrierKind?: string };",
    )).toHaveLength(1);
    expect(findBarrierSlotViolations(
      "interface Slot { readonly interruptRequest?: Promise<boolean>; }",
    )).toEqual([]);
  });

  it("catches Object.assign aimed at the two slots", () => {
    expect(findBarrierSlotViolations(
      'Object.assign(task, { interruptBarrierKind: "stop" });',
    )).toHaveLength(1);
    expect(findBarrierSlotViolations(
      "Object.assign(task, { interruptRequest });",
    )).toHaveLength(1);
  });

  it("catches an object literal or spread override that fills the slots", () => {
    expect(findBarrierSlotViolations(
      'const copy = { ...task, interruptBarrierKind: "stop" };',
    )).toHaveLength(1);
    expect(findBarrierSlotViolations(
      "const copy = { ...task, interruptRequest: pending };",
    )).toHaveLength(1);
  });

  it("allows leaving the slots empty when a task is first built", () => {
    expect(findBarrierSlotViolations(
      "const task = { interruptRequest: undefined, interruptBarrierKind: undefined };",
    )).toEqual([]);
  });
});
