export type OwnerAccessStopReason = "owner disabled" | "owner access changed";

export function isExplicitSessionStop(detail: unknown): detail is "user_stop" | OwnerAccessStopReason {
  return detail === "user_stop" || detail === "owner disabled" || detail === "owner access changed";
}
