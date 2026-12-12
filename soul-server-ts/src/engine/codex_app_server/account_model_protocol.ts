export interface GetAccountParams {
  refreshToken?: boolean;
}

export interface GetAccountResponse {
  account: { type: "apiKey" | "chatgpt" | "amazonBedrock" } | null;
  requiresOpenaiAuth: boolean;
}

export interface ModelListParams {
  cursor?: string | null;
  limit?: number | null;
  includeHidden?: boolean | null;
}

export interface AppServerModel {
  model: string;
  displayName: string;
  hidden: boolean;
  supportedReasoningEfforts: { reasoningEffort: string }[];
  defaultReasoningEffort: string;
}

export interface ModelListResponse {
  data: AppServerModel[];
  nextCursor: string | null;
}
