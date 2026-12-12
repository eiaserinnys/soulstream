import { useTranslation } from "react-i18next";
import type { ComponentProps } from "react";
import { MarkdownContent, useWorkspaceFileHref } from "@seosoyoung/soul-ui";
import { MarkdownImage } from "@seosoyoung/soul-ui/components/MarkdownImage";
import { CustomViewIframe } from "@seosoyoung/soul-ui/custom-view/CustomViewRenderer";
import { isImagePreviewMimeType, mimeTypeForFileName } from "../../../../../packages/wire-schema/src/attachments";
import { attachmentContentUrl, contextualLegacyUrl, type ChatAttachmentItem } from "@seosoyoung/soul-ui/lib/chat-attachment-model";
import type { CardReport, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { type AttachmentReadContext, attachmentUrlHasContext, cardAttachmentSelectionFromUrl, cardLegacyAttachmentSelectionFromUrl } from "../../card-attachment-selection";
import { failedReference, loadAttachmentAsset, unavailableItem, type AttachmentLoadResult, type AttachmentPlaceholderReference } from "../../attachment-asset-loader";

export type MarkdownSourceLink = NonNullable<ComponentProps<typeof MarkdownContent>["sourceLinkComponent"]>;

export function RequestPreview({ markdown, attachments, expanded, overflowing, linkComponent, onImageClick, onOpenAttachment }: { markdown: string; attachments: readonly CardAttachmentReference[]; expanded: boolean; overflowing: boolean; linkComponent: MarkdownSourceLink; onImageClick(src: string, alt: string, trigger?: HTMLElement): void; onOpenAttachment(reference: CardAttachmentReference, trigger: HTMLElement): void }) {
 const { t } = useTranslation();
 return <><div data-fold-preview="request" className={expanded ? undefined : "v3-card-three-lines"}><MarkdownContent content={markdown} onImageClick={onImageClick} sourceLinkComponent={linkComponent}/></div>{attachments.length ? <div className="v3-card-report-thumbnails">{attachments.map(reference => {
  const item = reference.item!;
  const src = item.previewUrl ?? item.originalUrl;
  if (!src) return null;
  return item.previewKind === "image" ? <MarkdownImage key={item.key} src={src} alt={reference.label} onOpen={(_src, _alt, trigger) => onOpenAttachment(reference, trigger)}/> : <a key={item.key} href={item.originalUrl ?? src} target="_blank" rel="noreferrer" title={reference.label} onClick={event => { event.preventDefault(); onOpenAttachment(reference, event.currentTarget); }}>{reference.label}</a>;
 })}</div> : null}{overflowing ? <span className="v3-card-collapse-hint">{expanded ? t("cards.collapse") : t("cards.showMore")}</span> : null}</>;
}

export function ReportPreview({ report, markdownBody, expanded, references, linkComponent, onImageClick }: { report: CardReport; markdownBody: string; expanded: boolean; references: readonly CardAttachmentReference[]; linkComponent: MarkdownSourceLink; onImageClick(src: string, alt: string, trigger?: HTMLElement): void }) {
 const { t } = useTranslation();
 const images = report.format === "markdown" ? [...markdownBody.matchAll(/!\[([^\]]*)\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)].slice(0, 2).map(match => ({ alt: match[1], src: match[2] })) : [];
 const summary = report.format === "html" ? report.body.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "").replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<[^>]+>/g, " ").trim() : markdownBody.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
 return <div data-report-id={report.id}><strong className="v3-card-report-title">{report.title}</strong>
  {expanded ? (report.format === "html" ? <CustomViewIframe html={report.body} title={report.title} className="v3-card-report-html"/> : <MarkdownContent content={markdownBody} codeBlockLayout="document" onImageClick={onImageClick} sourceLinkComponent={linkComponent}/>) : <><div className="v3-card-three-lines"><MarkdownContent content={summary} sourceLinkComponent={linkComponent}/></div>
   {images.length ? <div className="v3-card-report-thumbnails">{images.map((img, i) => <MarkdownImage key={i} src={img.src} alt={img.alt} onOpen={onImageClick}/>)}</div> : null}</>}
  <span className="v3-card-collapse-hint">{expanded ? t("cards.collapse") : t("cards.viewDetails")}</span>
 </div>;
}

export function sourceLinkComponent(cardId: string, origin: string, references: readonly CardAttachmentReference[], onOpen: (reference: CardAttachmentReference, references: readonly CardAttachmentReference[], trigger?: HTMLElement) => Promise<void>, internalLinkClick: (event: React.MouseEvent<HTMLAnchorElement>) => void, t: ReturnType<typeof useTranslation>["t"], onUserBubble = false): MarkdownSourceLink {
 const SourceLink: MarkdownSourceLink = ({ href, children, onClick, node, ...props }) => {
  const fileHref = useWorkspaceFileHref(href);
  const candidate = href ? referenceFromUrl(href, cardId, origin, String(children ?? t("cards.attachment")), "link", [], t) : null;
  const reference = candidate ? (references.find(item => item.kind === "link" && item.key.startsWith(`${candidate.key}:markdown:`) && item.position === node?.position?.start.offset) ?? referenceFromUrl(href!, cardId, origin, String(children ?? t("cards.attachment")), "link", references, t)) : null;
  return <a className={onUserBubble ? "text-white underline decoration-white/70 underline-offset-2 hover:decoration-white" : "text-accent-blue hover:underline"} target="_blank" rel="noopener noreferrer" {...props} href={fileHref}
   onClick={event => { onClick?.(event); if (reference) { event.preventDefault(); void onOpen(reference, ensureReference(references, reference), event.currentTarget); } else internalLinkClick(event); }}>{children}</a>;
 };
 return SourceLink;
}

export function markdownAttachmentReferences(markdown: string, cardId: string, origin: string, t: ReturnType<typeof useTranslation>["t"]): CardAttachmentReference[] {
 const visibleMarkdown = removeCode(markdown);
 const references: CardAttachmentReference[] = [];
 const definitions = new Map([...visibleMarkdown.matchAll(/^[ \t]{0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>]+)>|(\S+))/gm)].map(match => [normalizeReferenceLabel(match[1]!), match[2] ?? match[3]!]));
 const pattern = /(!?)\[([^\]\n]*)\](?:\((<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\)|\[([^\]\n]*)\])?/g;
 for (const match of visibleMarkdown.matchAll(pattern)) {
  if (visibleMarkdown[match.index! + match[0].length] === ":") continue;
  const target = match[3] ?? definitions.get(normalizeReferenceLabel(match[4] || match[2]!));
  if (!target) continue;
  const url = target.startsWith("<") ? target.slice(1, -1) : target;
  const reference = referenceFromUrl(url, cardId, origin, match[2] || t("cards.attachment"), match[1] ? "image" : "link", [], t);
  if (reference) references.push({ ...occurrenceReference(reference, `markdown:${match.index}`), position: match.index });
 }
 return references;
}

function normalizeReferenceLabel(label: string): string { return label.trim().replace(/\s+/g, " ").toLowerCase(); }
export function occurrenceReference(reference: CardAttachmentReference, suffix: string): CardAttachmentReference {
 const key = `${reference.key}:${suffix}`;
 return { ...reference, key, ...(reference.item ? { item: { ...reference.item, key } } : {}) };
}

export function referenceFromUrl(url: string, cardId: string, origin: string, label: string, kind: CardAttachmentReference["kind"], references: readonly CardAttachmentReference[], t: ReturnType<typeof useTranslation>["t"]): CardAttachmentReference | null {
 const selection = cardAttachmentSelectionFromUrl(url, cardId, origin);
 if (selection) return referenceForSelection(selection, url, label, kind, references);
 const legacy = cardLegacyAttachmentSelectionFromUrl(url, cardId, origin);
 return legacy ? legacyAttachmentReferenceFromSelection(legacy, label, kind, references, t) : null;
}

export function contextualizeMarkdownAttachmentUrls(markdown: string, cardId: string, origin: string): string {
 let fence: string | null = null;
 return markdown.split("\n").map(line => {
  const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
  if (fence !== null) { if (marker?.[0] === fence) fence = null; return line; }
  if (marker) { fence = marker[0]!; return line; }
  const definition = /^([ \t]{0,3}\[[^\]\n]+\]:[ \t]*)(<[^>]+>|\S+)/.exec(line);
  if (definition) { const target = definition[2]!; const wrapped = target.startsWith("<"); const url = wrapped ? target.slice(1, -1) : target; return line.replace(definition[0], `${definition[1]}${wrapped ? "<" : ""}${contextualizeAttachmentUrl(url, cardId, origin)}${wrapped ? ">" : ""}`); }
  return replaceMarkdownLinksOutsideInlineCode(line, url => contextualizeAttachmentUrl(url, cardId, origin));
 }).join("\n");
}

function replaceMarkdownLinksOutsideInlineCode(line: string, transform: (url: string) => string): string {
 const code = /(`+)[^`\n]*?\1/g;
 const link = /(!?)\[([^\]]*)\]\((<[^>]+>|[^\s)]+)(\s+"[^"]*")?\)/g;
 let output = "";
 let cursor = 0;
 for (const match of line.matchAll(code)) {
  const start = match.index ?? 0;
  output += replaceMarkdownLinks(line.slice(cursor, start), link, transform) + match[0];
  cursor = start + match[0].length;
 }
 return output + replaceMarkdownLinks(line.slice(cursor), link, transform);
}

function replaceMarkdownLinks(text: string, pattern: RegExp, transform: (url: string) => string): string {
 return text.replace(pattern, (whole, image, label, wrappedUrl, title) => {
  const wrapped = wrappedUrl.startsWith("<");
  const url = wrapped ? wrappedUrl.slice(1, -1) : wrappedUrl;
  const next = transform(url);
  if (next === url) return whole;
  return `${image}[${label}](${wrapped ? `<${next}>` : next}${title ?? ""})`;
 });
}

function contextualizeAttachmentUrl(url: string, cardId: string, origin: string): string {
 if (attachmentUrlHasContext(url, origin)) return url;
 const selection = cardAttachmentSelectionFromUrl(url, cardId, origin);
 if (selection) return attachmentContentUrl(selection.attachmentId, selection.context, hasDownloadFlag(url, origin));
 const legacy = cardLegacyAttachmentSelectionFromUrl(url, cardId, origin);
 return legacy ? contextualLegacyUrl(legacy.nodeId, legacy.path, legacy.context, hasDownloadFlag(url, origin)) : url;
}

function hasDownloadFlag(url: string, origin: string): boolean {
 try { return new URL(url, origin).searchParams.get("download") === "true"; } catch { return false; }
}

function removeCode(markdown: string): string {
 let fence: string | null = null;
 const mask = (line: string) => line.replace(/[^\n]/g, " ");
 const lines = markdown.split("\n").map(line => {
  const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
  if (fence === null) { if (marker) { fence = marker[0]!; return mask(line); } return line; }
  if (marker?.[0] === fence) fence = null;
  return mask(line);
 });
 return lines.join("\n").replace(/(`+)[^`\n]*?\1/g, mask);
}

export function legacyAttachmentReference(cardId: string, attachment: CardRow["attachments"][number], t: ReturnType<typeof useTranslation>["t"]): CardAttachmentReference {
 return legacyAttachmentReferenceFromSelection({ nodeId: attachment.nodeId, path: attachment.path, context: { type: "card", id: cardId } }, attachment.name, "link", [], t, attachment.mimeType);
}

function legacyAttachmentReferenceFromSelection(selection: CardLegacyAttachmentSelection, label: string, kind: CardAttachmentReference["kind"], references: readonly CardAttachmentReference[], t: ReturnType<typeof useTranslation>["t"], mimeType?: string | null): CardAttachmentReference {
 const key = legacyReferenceKey(selection);
 const existing = references.find(reference => (reference.key === key || reference.key.startsWith(`${key}:`)) && reference.label === label);
 if (existing) return existing;
 const name = legacyPathName(selection.path, t);
 const previewKind = legacyPreviewKind(mimeType, selection.path);
 const previewUrl = contextualLegacyUrl(selection.nodeId, selection.path, selection.context);
 const item: ChatAttachmentItem = {
  key, name, mimeType: mimeType ?? null, byteSize: null, previewKind, availability: "ready",
  previewUrl: previewKind === "info" ? null : previewUrl, originalUrl: contextualLegacyUrl(selection.nodeId, selection.path, selection.context, true), legacySources: [],
  source: { kind: "legacy", nodeId: selection.nodeId, path: selection.path, context: selection.context },
 };
 return { key: item.key, url: previewUrl, label, kind: previewKind === "image" ? "image" : kind, context: selection.context, item };
}

function legacyReferenceKey(selection: CardLegacyAttachmentSelection): string {
 return `legacy:${JSON.stringify([selection.nodeId, selection.path, selection.context])}`;
}

function legacyPathName(path: string, t: ReturnType<typeof useTranslation>["t"]): string {
 const name = path.split("/").filter(Boolean).at(-1) ?? t("cards.attachment");
 try { return decodeURIComponent(name); } catch { return name; }
}

function legacyPreviewKind(mimeType: string | null | undefined, path?: string): ChatAttachmentItem["previewKind"] {
 const normalized = mimeType?.toLowerCase().split(";", 1)[0];
 if (normalized && isImagePreviewMimeType(normalized)) return "image";
 if (normalized?.startsWith("text/") || normalized === "application/json") return "text";
 const pathMime = mimeTypeForFileName(path);
 if (pathMime && isImagePreviewMimeType(pathMime)) return "image";
 if (path && /\.(?:txt|md|markdown|json|csv)$/i.test(path)) return "text";
 return "info";
}

function referenceForSelection(selection: CardAttachmentSelection, url: string, label: string, kind: CardAttachmentReference["kind"], references: readonly CardAttachmentReference[]): CardAttachmentReference {
 const key = `asset:${JSON.stringify([selection.attachmentId, selection.context])}`;
 return references.find(reference => (reference.key === key || reference.key.startsWith(`${key}:`)) && reference.label === label && reference.kind === kind)
  ?? { key, url, label, kind, context: selection.context, selection };
}

export function ensureReference(references: readonly CardAttachmentReference[], reference: CardAttachmentReference): readonly CardAttachmentReference[] {
 return references.some(item => item.key === reference.key) ? references : [...references, reference];
}

export type CardAttachmentSelection = { attachmentId: string; context: AttachmentReadContext };
type CardLegacyAttachmentSelection = { nodeId: string; path: string; context: AttachmentReadContext };
export type CardAttachmentReference = {
 key: string;
 position?: number;
 url: string;
 label: string;
 kind: "image" | "link";
 context: AttachmentReadContext;
 selection?: CardAttachmentSelection;
 item?: ChatAttachmentItem;
};
export async function loadCardAttachmentReference(reference: CardAttachmentReference, signal: AbortSignal, t: ReturnType<typeof useTranslation>["t"]): Promise<AttachmentLoadResult> {
 if (reference.item) return loadLegacyTextSize(reference, reference.item, signal, t);
 const selection = reference.selection;
 if (!selection) return { item: unavailableItem(placeholderReference(reference), "unavailable", reference.kind === "image" ? "image" : "info") };
 const result = await loadAttachmentAsset({ attachmentId: selection.attachmentId, context: selection.context, key: reference.key, label: reference.label }, signal, t);
 if (result.item.availability === "ready" || reference.kind !== "image") return result;
 return { ...result, item: { ...result.item, previewKind: "image" } };
}

async function loadLegacyTextSize(reference: CardAttachmentReference, item: ChatAttachmentItem, signal: AbortSignal, t: ReturnType<typeof useTranslation>["t"]): Promise<AttachmentLoadResult> {
 if (item.previewKind !== "text" || item.previewUrl === null || item.source.kind !== "legacy") return { item };
 let response: Response;
 try { response = await fetch(item.previewUrl, { method: "HEAD", credentials: "same-origin", signal }); }
 catch (error) { if (signal.aborted) throw error; return failedReference(placeholderReference(reference), undefined, reference.kind === "image" ? "image" : "info", t); }
 if (!response.ok) return failedReference(placeholderReference(reference), response.status, reference.kind === "image" ? "image" : "info", t);
 const length = Number(response.headers.get("content-length"));
 return { item: Number.isSafeInteger(length) && length >= 0 ? { ...item, byteSize: length } : item };
}

export function placeholderReference(reference: CardAttachmentReference): AttachmentPlaceholderReference {
 return {
  key: reference.key, label: reference.label, context: reference.context,
  ...(reference.selection ? { attachmentId: reference.selection.attachmentId } : {}),
  ...(reference.item ? { item: reference.item } : {}),
 };
}
