import { actionDefinition, type PageActionPayload } from "./schema.js";

function message(name: string, substitution?: string): string {
  return chrome.i18n.getMessage(name, substitution);
}

function field(label: string, value: string): string {
  return value ? `- ${label}: ${value}` : `- ${label}: (empty)`;
}

function block(label: string, value: string): string {
  if (!value) return `## ${label}\n\n(empty)`;
  return `## ${label}\n\n${value}`;
}

export function buildSoulstreamPrompt(payload: PageActionPayload): string {
  const action = actionDefinition(payload.action);
  const bodyLabel = payload.bodyTruncated
    ? message("promptBodyTruncatedHeading", String(payload.bodyCharLimit))
    : message("promptBodyHeading");
  const extractionNote = payload.extractionError
    ? `${payload.extractionStatus}: ${payload.extractionError}`
    : payload.extractionStatus;

  return [
    message("promptIntro"),
    "",
    message("promptAction", message(action.titleKey)),
    message("promptInstruction", message(action.instructionKey)),
    "",
    `## ${message("promptPageHeading")}`,
    "",
    field("URL", payload.url),
    field("Title", payload.title),
    field("Meta description", payload.metaDescription),
    field("Extraction", extractionNote),
    field("Source", payload.source),
    "",
    block(message("promptSelectionHeading"), payload.selectionText),
    "",
    block(bodyLabel, payload.bodyText),
    "",
    `## ${message("promptPrinciplesHeading")}`,
    "",
    `- ${message("promptPrincipleEvidence")}`,
    `- ${message("promptPrincipleLimits")}`,
    `- ${message("promptPrincipleSource")}`,
  ].join("\n");
}
