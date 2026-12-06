export type SendFn = (data: unknown) => Promise<void>;

export interface CommandLike {
  type?: string;
  requestId?: string;
  request_id?: string;
  agentSessionId?: string;
}

export type CommandTraceFields = {
  type: string | null;
  requestId: string | null;
  sessionId: string | null;
};

export type CommandHandler = (cmd: CommandLike) => Promise<void>;
export type CommandHandlerMap = Record<string, CommandHandler>;

export class CommandDispatchError extends Error {
  /**
   * Structured failure code forwarded to orch so an input error can be mapped to
   * a 4xx instead of the generic "node unavailable" 503.
   */
  readonly code: string | undefined;
  readonly details: Record<string, unknown> | undefined;

  constructor(message: string, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "CommandDispatchError";
    this.code = code;
    this.details = details;
  }
}

export type AckPolicy = "always" | "ifPresent" | "ifRequestId";
export type ErrorConverter = (err: unknown) => Error | undefined;

export function dispatchErrorFrom<E extends Error & { code?: string }>(
  errorClass: new (...args: never[]) => E,
  carryCode = false,
): ErrorConverter {
  return (err) =>
    err instanceof errorClass
      ? new CommandDispatchError(err.message, carryCode ? err.code : undefined)
      : undefined;
}

/**
 * Runs one command and sends its ack under an explicit per-command policy:
 * "always" sends, "ifPresent" skips a null ack, "ifRequestId" skips when the
 * command carries no request id. `convert` maps a domain error to the error
 * the dispatcher reports; unmatched errors are rethrown unchanged.
 */
export async function runCommand<Ack>(
  send: SendFn,
  cmd: CommandLike,
  policy: AckPolicy,
  run: () => Promise<Ack>,
  convert: ErrorConverter,
): Promise<void> {
  try {
    const ack = await run();
    if (policy === "always" || (policy === "ifPresent" ? ack : commandRequestId(cmd))) {
      await send(ack);
    }
  } catch (err) {
    throw convert(err) ?? err;
  }
}

export function commandRequestId(cmd: CommandLike): string {
  return cmd.requestId ?? cmd.request_id ?? "";
}

export function commandTraceFields(cmd: CommandLike): CommandTraceFields {
  return {
    type: nonEmptyString(cmd.type),
    requestId: nonEmptyString(cmd.requestId ?? cmd.request_id),
    sessionId: nonEmptyString(cmd.agentSessionId),
  };
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}
