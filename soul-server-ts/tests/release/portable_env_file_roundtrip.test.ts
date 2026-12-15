import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { readDeclaredEnvDocument } from "../../src/release/declared_env_document.js";
import { makeTempDir } from "../helpers/temp_dir.js";

const { formatEnvFile } = (await import("../../../portable-node/lib/config.mjs")) as unknown as {
  formatEnvFile(env: Record<string, string>): string;
};

const ROUNDTRIP_VALUES: Readonly<Record<string, string>> = {
  RUNTIME_EXECUTABLE:
    "D:\\soulstream\\portable-node\\.state\\runtimes\\claude\\2.1.219\\win-x64\\claude.exe",
  RUNTIME_DIR: "D:\\soulstream\\portable-node\\.state\\runner\\releases",
  NEW_TMP_NODE: "C:\\new\\tmp\\node.exe",
  PROGRAM_FILES: "C:\\Program Files\\nodejs",
  UNC_SHARE: "\\\\fileserver\\share\\runtimes",
  PATH_LIST: "D:\\a\\runtimes\\node;C:\\Windows\\system32;C:\\Program Files\\Git\\cmd",
  SINGLE_QUOTE: "C:\\Users\\O'Brien\\work",
  HASH: "D:\\build#1\\out",
  TRAILING_BACKSLASH: "D:\\soulstream\\",
  EMPTY: "",
  PLAIN: "abc123",
  MULTILINE: "line one\nline two",
};

describe("portable-node formatEnvFile dotenv round-trip", () => {
  it("writes values that readDeclaredEnvDocument reads back unchanged", async () => {
    const directory = await makeTempDir("portable-env-roundtrip-");
    const path = join(directory, ".env.soul-server-ts");
    await writeFile(path, formatEnvFile(ROUNDTRIP_VALUES));

    const { declared, present } = await readDeclaredEnvDocument(path);
    expect(present).toBe(true);
    for (const [key, expected] of Object.entries(ROUNDTRIP_VALUES)) {
      expect(declared[key], key).toBe(expected);
    }
  });

  it("throws an error naming the key when no quoting form preserves the value", () => {
    const key = "UNREPRESENTABLE_VALUE";
    expect(() => formatEnvFile({ [key]: "D:\\soulstream\\portable-node\nnext line" })).toThrow(key);
  });
});
