import { useCallback, useMemo, useState } from "react";
import type { InternalLinkTarget } from "@seosoyoung/soul-ui";
import { AttachmentViewer } from "@seosoyoung/soul-ui/components/AttachmentViewer";
import type { ChatAttachmentItem } from "@seosoyoung/soul-ui/lib/chat-attachment-model";
import { CardImageViewer } from "./CardImageViewer";
import { DocumentReaderDialog } from "./DocumentReaderDialog";
import { useDashboardInternalLinks, useRegisterDashboardLinkOpeners } from "./DashboardInternalLinks";
import { workspaceFileAttachment } from "./session-workspace-attachment";

type AttachmentFileTarget = Extract<InternalLinkTarget, { kind: "attachment" }>;

function textAttachment(href: string, { nodeId, path }: AttachmentFileTarget): ChatAttachmentItem {
  const url = href.split("#", 1)[0]!;
  return { key: url, name: path.split(/[\\/]/).at(-1) ?? path, mimeType: null, byteSize: null, previewKind: "text", availability: "ready", previewUrl: url, originalUrl: `${url}&download=true`, legacySources: [], source: { kind: "unavailable", path, context: { type: "owner" } } };
}

export function InternalLinkViewers() {
  const { selectedDocumentId, selectedImage, selectedAttachment, attachmentReturnFocus, openDocument, openImage, openAttachment, closeDocument, closeImage, closeAttachment } = useDashboardInternalLinks();
  const [file, setFile] = useState<{ item: ChatAttachmentItem; trigger: HTMLElement | null } | null>(null);
  const openFile = useCallback((item: ChatAttachmentItem) => {
    setFile({ item, trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null });
    return true;
  }, []);
  const openers = useMemo(() => ({
    document: (target: InternalLinkTarget) => target.kind === "document" ? openDocument(target.documentId) : false,
    attachment: (target: InternalLinkTarget, href: string) => target.kind !== "attachment" ? false
      : target.isImage ? openImage(href) : openFile(textAttachment(href, target)),
    attachment_asset: (target: InternalLinkTarget, _href: string, label?: string) => target.kind === "attachment_asset" ? openAttachment(target, label) : false,
    workspace_file: (target: InternalLinkTarget) => target.kind === "workspace_file" ? openFile(workspaceFileAttachment(target.sessionId, target.path, null)) : false,
  }), [openAttachment, openDocument, openFile, openImage]);
  useRegisterDashboardLinkOpeners(openers);
  const attachment = selectedAttachment?.image.attachment;
  return <>
    <DocumentReaderDialog documentId={selectedDocumentId} onClose={closeDocument}/>
    <CardImageViewer image={selectedImage} onClose={closeImage}/>
    <CardImageViewer
      image={selectedAttachment?.image ?? null}
      attachments={attachment ? [attachment] : []}
      attachmentStatus={attachment && selectedAttachment?.status ? { [attachment.key]: selectedAttachment.status } : undefined}
      returnFocus={attachmentReturnFocus}
      onClose={closeAttachment}
    />
    <AttachmentViewer
      items={file ? [file.item] : []}
      index={file ? 0 : null}
      onIndexChange={() => {}}
      onClose={() => setFile(null)}
      returnFocus={file?.trigger}
    />
  </>;
}
