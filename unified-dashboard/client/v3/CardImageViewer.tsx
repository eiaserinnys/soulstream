import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, Dialog, DialogPopup, DialogTitle } from "@seosoyoung/soul-ui";
import { ScrollArea } from "@seosoyoung/soul-ui/components/ui/scroll-area";
import { AttachmentViewer } from "@seosoyoung/soul-ui/components/AttachmentViewer";
import {
  AttachmentViewerFitToggle,
  AttachmentViewerImageStatus,
  AttachmentViewerProbes,
  useAttachmentViewerImage,
} from "@seosoyoung/soul-ui/components/AttachmentViewerImage";
import { useHeicImageSource } from "@seosoyoung/soul-ui/lib/image-source";
import type { ChatAttachmentItem } from "@seosoyoung/soul-ui/lib/chat-attachment-model";
import { registerDashboardReader, updateDashboardReaderPlacement } from "../pwa/dashboard-reload";

export interface CardImageSelection { src: string; alt: string; attachment?: ChatAttachmentItem }
export interface CardAttachmentStatus { message: string; onRetry?(): void }
export interface CardImageCompare { label: string; active: boolean; onToggle(): void; content: ReactNode | ((state: { index: number; count: number }) => ReactNode) }
export interface CardImageTarget { label: string; onSelect(): void }

/** Shared dialog surface for card timeline and check item evidence images. */
export function CardImageViewer({ image, attachments, attachmentStatus, returnFocus, onClose, compare, targetAction }: { image: CardImageSelection | null; attachments?: readonly ChatAttachmentItem[]; attachmentStatus?: Readonly<Record<string, CardAttachmentStatus>>; returnFocus?: HTMLElement | null; onClose(): void; compare?: CardImageCompare; targetAction?: CardImageTarget }) {
  const { t } = useTranslation();
  const [attachmentCursor, setAttachmentCursor] = useState<{ key: string; index: number } | null>(null);
  const [headerHost, setHeaderHost] = useState<HTMLElement | null>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const setPopupRef = useCallback((popup: HTMLDivElement | null) => {
    popupRef.current = popup;
    updateDashboardReaderPlacement();
  }, []);
  const mediaRef = useRef<HTMLDivElement>(null);
  const plainImage = image && !image.attachment ? image : null;
  const isOpen = image !== null;
  const imageViewer = useAttachmentViewerImage({
    popupRef,
    mediaRef,
    src: plainImage?.src,
    mimeType: null,
    label: plainImage?.alt || t("cards.image"),
  });
  const heic = useHeicImageSource(plainImage?.src, null);
  const imageFailed = imageViewer.state === "failed";
  const attachmentItems = image?.attachment
    ? attachments?.length ? [...attachments] : [image.attachment]
    : [];
  const selectedAttachmentIndex = image?.attachment
    ? attachmentItems.findIndex(item => item.key === image.attachment!.key)
    : -1;
  const attachmentIndex = image?.attachment
    ? attachmentCursor?.key === image.attachment.key
      ? Math.min(attachmentCursor.index, attachmentItems.length - 1)
      : Math.max(0, selectedAttachmentIndex)
    : 0;

  useEffect(() => isOpen ? registerDashboardReader(() => ({ popup: popupRef.current })) : undefined, [isOpen, Boolean(image?.attachment), attachmentIndex]);

  // The attachment viewer owns its dialog and exposes no header slot, so the
  // revision compare toggle and the evidence target action mount into its
  // header node instead of replacing the media panel.
  useEffect(() => {
    if (!image?.attachment || (!compare && !targetAction)) {
      setHeaderHost(null);
      return;
    }
    const locate = () => popupRef.current?.querySelector<HTMLElement>('[data-slot="dialog-header"]') ?? null;
    const found = locate();
    if (found) {
      setHeaderHost(found);
      return;
    }
    const observer = new MutationObserver(() => {
      const host = locate();
      if (!host) return;
      setHeaderHost(host);
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [image?.attachment, Boolean(compare), Boolean(targetAction)]);

  useEffect(() => {
    if (!image) setAttachmentCursor(null);
  }, [image]);

  useEffect(() => {
    if (!image) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [image, onClose]);

  if (image?.attachment) {
    const status=attachmentStatus?.[attachmentItems[attachmentIndex]!.key];
    return <>
      <AttachmentViewer
        items={attachmentItems}
        index={attachmentIndex}
        onIndexChange={index => setAttachmentCursor({ key: image.attachment!.key, index })}
        onClose={onClose}
        returnFocus={returnFocus}
        popupRef={popupRef}
        onPopupChange={updateDashboardReaderPlacement}
        panelContent={compare?.active?(typeof compare.content==="function"?compare.content({index:attachmentIndex,count:attachmentItems.length}):compare.content):status?<div className="chat-attachment-state chat-image-status" role="status"><span data-v3-selectable-content="true">{status.message}</span>{status.onRetry?<Button variant="outline" size="sm" onClick={status.onRetry}>{t("cards.retry")}</Button>:null}</div>:undefined}
      />
      {headerHost&&(compare||targetAction)?createPortal(<div className="v3-chronicle-viewer-actions">
        {compare?<Button size="sm" variant={compare.active?"default":"outline"} aria-pressed={compare.active} onClick={compare.onToggle}>{compare.label}</Button>:null}
        {targetAction?<Button size="sm" variant="default" onClick={targetAction.onSelect}>{targetAction.label}</Button>:null}
      </div>,headerHost):null}
    </>;
  }

  const viewerImage = !imageFailed && plainImage ? (
    <div ref={mediaRef} className="attachment-viewer-media">
      <div className="chat-image-frame">
        <img
          src={heic.displaySrc}
          alt={plainImage.alt}
          className="attachment-viewer-image max-w-full object-contain"
          onLoad={() => imageViewer.onImageLoad()}
          onError={() => {
            // A browser that cannot paint HEIC reports an error first; decode it
            // lazily and report only if that also fails.
            if (heic.tryDecode()) return;
            imageViewer.onImageError();
          }}
        />
      </div>
    </div>
  ) : null;

  return <Dialog open={Boolean(image)} onOpenChange={open => { if (!open) onClose(); }}>
    <DialogPopup
      ref={setPopupRef}
      initialFocus={popupRef}
      className="v3-surface image-viewer-popup" data-viewer-header="none"
      {...imageViewer.popupAttributes}
      style={imageViewer.popupStyle}
      {...(returnFocus ? { finalFocus: () => returnFocus } : {})}
    >
      <DialogTitle className="sr-only">{image?.alt || t("cards.image")}</DialogTitle>
      {image ? <figure className="v3-card-image-expanded" data-image-failed={imageFailed || undefined}>
        <div className="attachment-viewer-image-body" data-image-state={imageViewer.state}>
          {imageViewer.state !== "failed" && (imageViewer.reading ? (
            <ScrollArea
              className="attachment-viewer-scroll"
              {...imageViewer.scrollAreaProps}
              viewportRef={imageViewer.viewportRef}
              viewportProps={imageViewer.viewportProps}
            >
              {viewerImage}
            </ScrollArea>
          ) : viewerImage)}
          <AttachmentViewerImageStatus
            state={imageViewer.state}
            message={t("cards.fileLoadError")}
            retryable={imageViewer.retryable}
            onRetry={imageViewer.retry}
          />
        </div>
        {image.alt ? <figcaption data-v3-selectable-content="true">{image.alt}</figcaption> : null}
      </figure> : null}
      {image && imageViewer.showToggle && (
        <AttachmentViewerFitToggle
          label={imageViewer.toggleLabel}
          icon={imageViewer.toggleIcon}
          onToggle={imageViewer.toggleFit}
        />
      )}
      {image && (
        <AttachmentViewerProbes
          areaRef={imageViewer.areaProbeRef}
          referenceRef={imageViewer.referenceProbeRef}
        />
      )}
    </DialogPopup>
  </Dialog>;
}
