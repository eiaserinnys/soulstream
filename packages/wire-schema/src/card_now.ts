export type CardNowSystem =
  | { code: "assignmentChanged" | "limitResumed" | "verificationResumed" | "ownerSilent" | "stalledNoReport" | "assigneeError" | "authWait" | "authResumed" }
  | { code: "limitWait"; params: { resumeAt: string } }
  | { code: "verificationWait"; params: { waitingFor: string; wakeAt: string } }
  | { code: "merged"; params: { cardLabel: string } };
