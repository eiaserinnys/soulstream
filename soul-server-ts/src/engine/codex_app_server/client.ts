import type {
  AppServerNotification,
  AppServerRequestId,
  AppServerResponseError,
  AppServerServerRequest,
  InitializeParams,
  InitializeResponse,
  GetAccountRateLimitsResponse,
  HooksListParams,
  HooksListResponse,
  ThreadResumeParams,
  ThreadResumeResponse,
  ThreadStartParams,
  ThreadStartResponse,
  TurnInterruptParams,
  TurnInterruptResponse,
  TurnStartParams,
  TurnStartResponse,
  TurnSteerParams,
  TurnSteerResponse,
} from "./protocol.js";
import type {
  GetAccountParams,
  GetAccountResponse,
  ModelListParams,
  ModelListResponse,
} from "./account_model_protocol.js";
import {
  AppServerRpcError,
  JsonRpcAppServerClient,
  type AppServerTransport,
  type JsonRpcAppServerClientOptions,
} from "./transport.js";

export { AppServerRpcError };

export class CodexAppServerClient {
  private readonly rpc: JsonRpcAppServerClient;

  constructor(
    transport: AppServerTransport,
    options: JsonRpcAppServerClientOptions = {},
  ) {
    this.rpc = new JsonRpcAppServerClient(transport, options);
  }

  get pendingRequestCount(): number {
    return this.rpc.pendingRequestCount;
  }

  initialize(params: InitializeParams): Promise<InitializeResponse> {
    return this.rpc.request("initialize", params);
  }

  startThread(params: ThreadStartParams): Promise<ThreadStartResponse> {
    return this.rpc.request("thread/start", params);
  }

  resumeThread(params: ThreadResumeParams): Promise<ThreadResumeResponse> {
    return this.rpc.request("thread/resume", params);
  }

  startTurn(params: TurnStartParams): Promise<TurnStartResponse> {
    return this.rpc.request("turn/start", params);
  }

  steerTurn(params: TurnSteerParams): Promise<TurnSteerResponse> {
    return this.rpc.request("turn/steer", params);
  }

  interruptTurn(params: TurnInterruptParams): Promise<TurnInterruptResponse> {
    return this.rpc.request("turn/interrupt", params);
  }

  readAccountRateLimits(): Promise<GetAccountRateLimitsResponse> {
    return this.rpc.request("account/rateLimits/read", {});
  }

  readAccount(params: GetAccountParams): Promise<GetAccountResponse> {
    return this.rpc.request("account/read", params);
  }

  listModels(params: ModelListParams): Promise<ModelListResponse> {
    return this.rpc.request("model/list", params);
  }

  listHooks(params: HooksListParams): Promise<HooksListResponse> {
    return this.rpc.request("hooks/list", params);
  }

  onNotification(handler: (notification: AppServerNotification) => void): () => void {
    return this.rpc.onNotification((message) => {
      handler(message as AppServerNotification);
    });
  }

  onServerRequest(handler: (request: AppServerServerRequest) => void): () => void {
    return this.rpc.onServerRequest(handler);
  }

  resolveServerRequest(id: AppServerRequestId, result: unknown): Promise<void> {
    return this.rpc.resolveServerRequest(id, result);
  }

  rejectServerRequest(
    id: AppServerRequestId,
    error: AppServerResponseError,
  ): Promise<void> {
    return this.rpc.rejectServerRequest(id, error);
  }

  onError(handler: (error: Error) => void): () => void {
    return this.rpc.onError(handler);
  }

  onClose(handler: (error?: Error) => void): () => void {
    return this.rpc.onClose(handler);
  }

  close(): Promise<void> {
    return this.rpc.close();
  }
}
