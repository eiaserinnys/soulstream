import type {
  AppServerThread,
  AppServerTurnError,
  AppServerThreadTokenUsage,
  AppServerThreadItem,
  AppServerTurn,
} from "./protocol.js";

export type AppServerNotification =
  | {
      method: "thread/started";
      params: { thread: AppServerThread };
    }
  | {
      method: "turn/started";
      params: { threadId: string; turn: AppServerTurn };
    }
  | {
      method: "turn/completed";
      params: { threadId: string; turn: AppServerTurn };
    }
  | {
      method: "thread/tokenUsage/updated";
      params: { threadId: string; turnId: string; tokenUsage: AppServerThreadTokenUsage };
    }
  | {
      method: "item/started";
      params: {
        threadId: string;
        turnId: string;
        startedAtMs?: number;
        item: AppServerThreadItem;
      };
    }
  | {
      method: "item/completed";
      params: {
        threadId: string;
        turnId: string;
        completedAtMs?: number;
        item: AppServerThreadItem;
      };
    }
  | {
      method: "item/agentMessage/delta";
      params: { threadId: string; turnId: string; itemId: string; delta: string };
    }
  | {
      method:
        | "command/exec/outputDelta"
        | "item/commandExecution/outputDelta"
        | "item/fileChange/outputDelta";
      params: { threadId: string; turnId: string; itemId: string; delta: string };
    }
  | {
      method:
        | "item/mcpToolCall/progress"
        | "item/reasoning/textDelta"
        | "item/reasoning/summaryTextDelta";
      params: { threadId: string; turnId: string; itemId: string; message?: string; delta?: string };
    }
  | {
      method: "error";
      params: {
        threadId?: string;
        turnId?: string;
        willRetry?: boolean;
        error: AppServerTurnError;
      };
    }
  | {
      method: string;
      params?: unknown;
    };
