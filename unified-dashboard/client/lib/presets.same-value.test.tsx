/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useNodeModelPresetCatalog } from "./use-node-model-preset-catalog";
import { enableReactAct } from "../tests/dom_test_helpers";

const translation = vi.hoisted(() => ({ t: (value: string) => value }));
vi.mock("react-i18next", () => ({ useTranslation: () => translation }));

it("keeps a node's catalog during a same-node reload and applies changed results", async () => {
  enableReactAct();
  let resolve!: (response: Response) => void;
  const initial = [{ id: "a", label: "A" }];
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ model_presets: initial })).mockImplementationOnce(() => new Promise(r => { resolve = r; })).mockResolvedValueOnce(Response.json({ model_presets: [{ id: "b", label: "B" }] }));
  vi.stubGlobal("fetch", fetcher);
  const root = createRoot(document.createElement("div"));
  let result!: ReturnType<typeof useNodeModelPresetCatalog>;
  function Probe() { result = useNodeModelPresetCatalog("node"); return null; }
  await act(async () => root.render(<Probe />));
  const first = result;
  translation.t = (value: string) => value + "!";
  await act(async () => root.render(<Probe />));
  expect(result).toBe(first);
  await act(async () => resolve(Response.json({ model_presets: initial })));
  expect(result).toBe(first);
  translation.t = (value: string) => value + "?";
  await act(async () => root.render(<Probe />));
  expect(result.presets[0]?.id).toBe("b");
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
