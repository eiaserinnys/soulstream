import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect, it, vi } from "vitest";
import { AtomInstanceSource } from "../src/atom_instance_source.js";

it("uses a runtime registry and keeps the last good value on failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "atom-instances-"));
  const registry = { version: 1, defaultId: "inst-a", instances: [{ id: "inst-a", label: "A", serverUrl: "https://atom-a.test", publicUrl: null, rootNodeId: null, apiKey: "key-a" }] };
  const fetchRuntime = vi.fn().mockResolvedValueOnce(registry).mockRejectedValue(new Error("unavailable"));
  const source = new AtomInstanceSource({ cachePath: join(directory, "cache.json"), runtimeUrl: "https://orch.test/api/atom-instances/runtime", logger: pino({ level: "silent" }), fetchRuntime });
  try {
    await source.initialize();
    expect(source.snapshot()).toEqual(registry);
    await source.refresh();
    expect(source.snapshot()).toEqual(registry);
    const restarted = new AtomInstanceSource({ cachePath: join(directory, "cache.json"), runtimeUrl: "", logger: pino({ level: "silent" }), fetchRuntime });
    await restarted.initialize();
    expect(restarted.snapshot()).toEqual(registry);
    restarted.close();
  } finally { source.close(); await rm(directory, { recursive: true, force: true }); }
});
