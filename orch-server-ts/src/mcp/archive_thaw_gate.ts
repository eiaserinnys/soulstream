import { errorResult, type CallToolResult } from "@soulstream/mcp-contract";
import type { ThawResult } from "../archive/thaw_service.js";

export function archiveThawBlocked(thaw: ThawResult | undefined): CallToolResult | null {
  if (thaw === undefined || thaw.state === "ready") return null;
  if (thaw.state === "thawing") {
    return errorResult("보관된 기록을 불러오는 중입니다. 잠시 뒤 다시 조회하세요.");
  }
  return errorResult(`보관된 기록을 불러오지 못했습니다(${thaw.reason}).`);
}
