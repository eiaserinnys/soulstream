import { expect, it } from "vitest";
import { workspaceFileAttachment } from "./session-workspace-attachment";

it.each([
  ["a.md", "text"],
  ["a.py", "text"],
  ["a.html", "text"],
  ["a.unknown", "text"],
  ["a.png", "image"],
  ["a.mp4", "info"],
  ["a.mp3", "info"],
  ["a.pdf", "info"],
  ["a.zip", "info"],
])("uses the expected preview kind for %s", (name, kind) => {
  expect(workspaceFileAttachment("s1", `docs/${name}`, 100).previewKind).toBe(kind);
});
