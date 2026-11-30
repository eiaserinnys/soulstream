import type { Translate } from "@soulstream/i18n";
import type { MarkdownDocument } from "../shared/types";

export interface RenameMarkdownDocumentInput {
  documentId: string;
  title: string;
  expectedVersion: number;
}

export interface UpdateMarkdownDocumentInput extends RenameMarkdownDocumentInput {
  body?: string;
}

export class MarkdownDocumentConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarkdownDocumentConflictError";
  }
}

export async function fetchMarkdownDocument(
  documentId: string,
  t: Translate,
  fetchImplementation: typeof globalThis.fetch = globalThis.fetch,
): Promise<MarkdownDocument> {
  const response = await fetchImplementation(
    `/api/markdown-documents/${encodeURIComponent(documentId)}`,
    {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    },
  );
  if (!response.ok) {
    throw new Error(t("shared.markdown.loadFailed", { status: response.status }));
  }
  return await response.json() as MarkdownDocument;
}

export async function deleteMarkdownDocument(
  documentId: string,
  t: Translate,
  fetchImplementation: typeof globalThis.fetch = globalThis.fetch,
): Promise<void> {
  const response = await fetchImplementation(
    `/api/markdown-documents/${encodeURIComponent(documentId)}`,
    {
      method: "DELETE",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    },
  );
  if (!response.ok) {
    throw new Error(t("shared.markdown.deleteFailed", { status: response.status }));
  }
}

export async function renameMarkdownDocument(
  input: RenameMarkdownDocumentInput,
  t: Translate,
  fetchImplementation: typeof globalThis.fetch = globalThis.fetch,
): Promise<MarkdownDocument> {
  return await updateMarkdownDocument(input, t, fetchImplementation);
}

export async function updateMarkdownDocument(
  input: UpdateMarkdownDocumentInput,
  t: Translate,
  fetchImplementation: typeof globalThis.fetch = globalThis.fetch,
): Promise<MarkdownDocument> {
  const fields: { title: string; body?: string; expectedVersion: number } = {
    title: input.title,
    ...(input.body !== undefined ? { body: input.body } : {}),
    expectedVersion: input.expectedVersion,
  };
  const response = await fetchImplementation(
    `/api/markdown-documents/${encodeURIComponent(input.documentId)}`,
    {
      method: "PUT",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(fields),
    },
  );
  if (response.status === 409) {
    throw new MarkdownDocumentConflictError(t("shared.markdown.conflict"));
  }
  if (!response.ok) {
    throw new Error(t("shared.markdown.saveFailed", { status: response.status }));
  }
  const confirmed = await fetchMarkdownDocument(input.documentId, t, fetchImplementation);
  const titleMatches = confirmed.title === input.title;
  const bodyMatches = input.body === undefined || confirmed.body === input.body;
  if (!titleMatches || !bodyMatches || confirmed.version <= input.expectedVersion) {
    throw new Error(t("shared.markdown.saveUnconfirmed"));
  }
  return confirmed;
}
