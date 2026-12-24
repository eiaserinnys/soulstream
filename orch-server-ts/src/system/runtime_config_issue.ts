import { StartupPreflightError } from "../runtime/startup_preflight.js";

export type RuntimeConfigIssue = {
  field: string;
  code: "format" | "required" | "different" | "reserved" | "absolute" | "tooLong" | "unsafe" | "loopback";
  relatedField?: string;
};

export class RuntimeConfigRuleError extends StartupPreflightError {
  constructor(readonly issue: RuntimeConfigIssue, message: string) {
    super(message);
  }
}
