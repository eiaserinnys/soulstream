/**
 * Soul Dashboard - 카탈로그(폴더) 타입 정의
 *
 * 사용자가 정의한 폴더 구조와 폴더별 설정(폴더 프롬프트, atom 트리 주입 등)을
 * 표현하는 타입. 카탈로그 상태는 세션 목록과 별개로 관리됩니다.
 */

import type { SessionSummary } from "./session-types";
import type { BoardItemType } from "@soulstream/wire-schema";
import type { CatalogSessionAssignment } from "@soulstream/wire-schema/catalog";

export type BoardContainerKind = "folder";

/** atom 트리 주입 설정 */
export interface AtomContextNodeSettings {
  nodeId: string;        // atom 트리 노드 ID
  nodeTitle?: string;    // 저장된 노드 표시 이름 (UUID 대신 이름 표시용)
  depth?: number;        // 컴파일 깊이 (기본 3)
  titlesOnly?: boolean;  // 제목만 가져올지 (기본 false)
  mode?: "full" | "index" | "titles"; // 명시 렌더 모드 (미지정 시 기존 방식)
}

/** 폴더 설정 */
export interface FolderSettings {
  cardRules?: {version:1;ruleSet?:"independent-review@1";reviewerAgentId?:string;rules?:{id:string}[];disabled?:string[]};
  excludeFromFeed?: boolean;
  excludeFromNotification?: boolean;
  folderPrompt?: string;          // 새 세션 시작 시 컨텍스트에 주입할 지시사항
  atomContextNode?: AtomContextNodeSettings; // atom 트리 주입 설정
}

/** 카탈로그 폴더 */
export interface CatalogFolder {
  kind?: string;
  id: string;
  name: string;
  sortOrder: number;
  parentFolderId?: string | null;
  projectPageId?: string | null;
  starred?: boolean;
  projectPageVersion?: number | null;
  status: "open" | "completed";
  version: number;
  archived: boolean;
  settings?: FolderSettings;
  createdAt?: string;
  updatedAt?: string;
}

/** 폴더 drag/reorder mutation 항목 */
export interface CatalogFolderReorderItem {
  confirmAccessLoss?: boolean;
  id: string;
  sortOrder: number;
  parentFolderId?: string | null;
}

export type CatalogBoardItemType = Extract<BoardItemType,
  "session" | "markdown" | "subfolder" | "asset" | "frame" | "custom_view">;

export interface BoardContainerRef {
  kind: "folder";
  id: string;
}

export interface CatalogBoardItem {
  id: string;
  folderId: string;
  membershipKind?: "primary" | "reference";
  itemType: CatalogBoardItemType;
  itemId: string;
  x: number;
  y: number;
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

/** catalog_updated 신형 payload의 보드 항목별 변경분. null은 카탈로그 제거를 뜻한다. */
export type CatalogBoardItemsDelta = Record<string, CatalogBoardItem | null>;

export interface MarkdownDocument {
  id: string;
  title: string;
  body: string;
  version: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface CustomViewDocument {
  id: string;
  boardItemId: string;
  folderId: string;
  title?: string | null;
  html: string;
  revision: number;
  archived?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface CatalogState {
  homeFolderId?: string | null;
  folderLevels?: Record<string, "view" | "use" | "edit" | "manage"> | null;
  folderRootLevel?: "none" | "view" | "use" | "edit" | "manage" | null;
  folders: CatalogFolder[];
  sessions: Record<string, CatalogSessionAssignment>;
  boardItems?: CatalogBoardItem[];
  sessionList?: SessionSummary[];
}
