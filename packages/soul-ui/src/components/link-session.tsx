import { createContext, useContext, type ReactNode } from "react";
import { workspaceFileLinkPath, workspaceFileUrl } from "../lib/internal-link";

const LinkSessionContext = createContext<string | null>(null);

/** 안쪽 글을 쓴 세션. 비어 있으면 바깥(카드 담당) 세션을 잇는다. */
export function LinkSessionProvider({ sessionId, children }: { sessionId?: string | null; children: ReactNode }) {
  const outerSessionId = useContext(LinkSessionContext);
  return <LinkSessionContext.Provider value={sessionId || outerSessionId}>{children}</LinkSessionContext.Provider>;
}

/** 작업 폴더 파일 링크는 글을 쓴 세션의 파일 주소로 바꾼다. 세션을 모르거나 다른 링크면 그대로다. */
export function useWorkspaceFileHref(href: string | undefined): string | undefined {
  const sessionId = useContext(LinkSessionContext);
  if (!href || !sessionId) return href;
  const path = workspaceFileLinkPath(href);
  return path === null ? href : workspaceFileUrl(sessionId, path);
}
