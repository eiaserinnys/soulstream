import { describe, expect, it } from "vitest";

import { skillHandlers } from "../src/mcp/skill_handlers.js";
import type { McpHostOptions } from "../src/mcp/types.js";

const SKILL_CATALOG_NODE_ID = "11111111-1111-4111-8111-111111111111";
const DOMAIN_CATALOG_NODE_ID = "22222222-2222-4222-8222-222222222222";

function entry(name: string): string {
  return `## ${name}\ndescription: Example.\nbody_node_id: 33333333-3333-4333-8333-333333333333\n`;
}

const options = {
  skills: {
    enabled: true,
    serverUrl: "https://atom.example.test",
    apiKey: "atom-test-key",
    nodeId: SKILL_CATALOG_NODE_ID,
    catalogsNodeId: DOMAIN_CATALOG_NODE_ID,
    logger: { warn: () => {} },
    httpClient: {
      get: async ({ url }: { url: string }) => ({
        statusCode: 200,
        body: {
          markdown: url.includes(SKILL_CATALOG_NODE_ID)
            ? ["report", "report-build", "report-check", "report-share", "unrelated"].map(entry).join("\n")
            : `${entry("sketching-catalog <!-- node:44444444-4444-4444-8444-444444444444 -->")}axis: [example.axis]\ncomposition: orthogonal\n`,
        },
      }),
    },
  },
} as unknown as McpHostOptions;

async function loadError(name: string): Promise<string> {
  const result = await skillHandlers.load_skill(options, { name });
  expect(result.isError).toBe(true);
  return (result.content[0] as { text: string }).text;
}

describe("load_skill for an unknown name", () => {
  it("keeps the head line and adds at most three similar names and the script folder guide", async () => {
    const guide = "스크립트만 든 공통 파일 폴더는 load_skill 대상이 아니며 $AGENT_COMMON_FILES_DIR/skills/<이름>/scripts/ 아래 파일을 경로로 직접 실행합니다.";

    expect(await loadError("reprot")).toBe(`Skill not found: reprot\n비슷한 이름: report\n${guide}`);
    expect((await loadError("report-")).split("\n")[1]).toBe("비슷한 이름: report, report-build, report-check");
    expect(await loadError("sketching-catalg")).toContain("비슷한 이름: sketching-catalog\n");
    expect(await loadError("seal")).toBe(`Skill not found: seal\n${guide}`);
  });
});
