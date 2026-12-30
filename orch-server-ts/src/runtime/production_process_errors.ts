export type ProcessErrorHandlerOptions = {
  readonly runtimeProcess?: Pick<NodeJS.Process, "on" | "removeListener">;
  readonly logger?: Pick<Console, "error">;
};

export function installProductionProcessErrorHandlers(
  options: ProcessErrorHandlerOptions = {},
): () => void {
  const runtimeProcess = options.runtimeProcess ?? process;
  const logger = options.logger ?? console;
  const onUnhandledRejection = (reason: unknown) => {
    logger.error("Unhandled promise rejection in orchestrator", {
      event: "orchestrator.unhandled_rejection",
      reason,
    });
  };
  const onUncaughtException = (
    error: Error,
    origin: NodeJS.UncaughtExceptionOrigin,
  ) => {
    logger.error("Uncaught exception in orchestrator", {
      event: "orchestrator.uncaught_exception",
      error,
      origin,
      fatal: true,
    });
  };
  runtimeProcess.on("unhandledRejection", onUnhandledRejection);
  runtimeProcess.on("uncaughtExceptionMonitor", onUncaughtException);
  return () => {
    runtimeProcess.removeListener("unhandledRejection", onUnhandledRejection);
    runtimeProcess.removeListener("uncaughtExceptionMonitor", onUncaughtException);
  };
}
