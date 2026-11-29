import { afterEach, expect, it, vi } from "vitest";
import { createAtomToolPolicyReader } from "../src/context/atom_tool_policy.js";

const nodeId = "e64048b0-98c9-4f4f-9608-bc8e12fdc746";

afterEach(() => vi.unstubAllGlobals());

it("reads only the configured Atom card and rejects an invalid or missing policy", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  const read = createAtomToolPolicyReader({
    enabled: true,
    serverUrl: "https://atom.example",
    apiKey: "test",
  }, { warn: vi.fn() });
  const card = (json: string, language = "json") => Response.json({
    markdown: "# Claude tools\n\n```" + language + "\n" + json + "\n```",
  });
  fetch.mockResolvedValueOnce(card('{"disallowed_tools":["Bash","mcp__soulstream__list_sessions"]}'));
  fetch.mockResolvedValueOnce(card('{"disallowed_tools":[]}', "JSON"));
  fetch.mockResolvedValueOnce(card('{"disalowed_tools":["Bash"]}'));
  fetch.mockResolvedValueOnce(card('{"disallowed_tools":'));
  fetch.mockResolvedValueOnce(Response.json({ markdown: "# Claude tools\nNo policy" }));
  fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));

  await expect(read(nodeId)).resolves.toEqual(["Bash", "mcp__soulstream__list_sessions"]);
  expect(fetch).toHaveBeenCalledWith(
    `https://atom.example/api/tree/${nodeId}/compile?depth=0&max_chars=50000&include_ids=false`,
    expect.objectContaining({ headers: { "x-api-key": "test" } }),
  );
  await expect(read(nodeId)).resolves.toEqual([]);
  await expect(read(nodeId)).rejects.toThrow("must contain disallowed_tools");
  await expect(read(nodeId)).rejects.toThrow("contains invalid JSON");
  await expect(read(nodeId)).rejects.toThrow("must contain one fenced JSON block");
  await expect(read(nodeId)).rejects.toThrow("unavailable");
});
