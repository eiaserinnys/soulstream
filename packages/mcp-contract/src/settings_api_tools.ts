import { z } from "zod";
import type { McpToolDefinition } from "./tool_definitions.js";

export const settingsApiTools = {
  call_settings_api: { name: "call_settings_api", audience: "internal", config: {
    description: "대시보드 설정 화면이 쓰는 오케스트레이터 설정과 관리 API를 부른다. /api/admin/, /api/settings/, /api/mcp/ (host 제외), /api/nodes/<노드>/agent-logins 및 /api/nodes/<노드>/git, /api/agent-profiles 와 그 아래(에이전트 프로필 조회와 편집) 경로를 허용한다. 응답은 {status, body}이며 HTTP 오류도 같은 내용으로 반환한다.",
    inputSchema: { method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]), path: z.string().startsWith("/api/"), body: z.unknown().optional() },
  } },
} as const satisfies Record<string, McpToolDefinition>;
