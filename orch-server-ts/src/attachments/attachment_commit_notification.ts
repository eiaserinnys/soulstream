import type { CreateOwnedAttachmentCommitServiceOptions, OwnedAttachmentUpload } from "./attachment_commit_contract.js";

export function notifyCommitted(options: CreateOwnedAttachmentCommitServiceOptions, asset: OwnedAttachmentUpload): void {
  try {
    const pending = options.onCommitted?.({ attachmentId: asset.attachmentId, mimeType: asset.mimeType });
    void Promise.resolve(pending).catch(error => console.warn("Attachment commit callback failed", error));
  } catch (error) {
    console.warn("Attachment commit callback failed", error);
  }
}
