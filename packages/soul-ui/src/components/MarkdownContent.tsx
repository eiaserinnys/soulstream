import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type HTMLAttributes } from "react";
import { shallow } from "zustand/shallow";
import ReactMarkdown, { defaultUrlTransform, type Components, type UrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import rehypeHighlight from "rehype-highlight";
import {
  defaultAnchorClass,
  userBubbleAnchorClass,
  createAnchorComponent,
  markdownBlock,
  components,
  compactComponents,
  userBubbleComponents,
  compactUserBubbleComponents,
  createCopyableCodeBlock,
  createCopyableBlockquote,
} from "./markdown-components";
import { MarkdownImage } from "./MarkdownImage";
import { ChatImageAttachments, ChatImageViewer } from "./chat/ChatImageAttachments";
import type { AttachmentReadContext } from "@soulstream/wire-schema/attachments";
import type { ChatAttachmentItem } from "../lib/chat-attachment-model";
import { isLocalFileHref } from "../lib/internal-link";
import {
  buildStructuredChatImageItems,
  createChatMarkdownImageModel,
  createChatMarkdownImageRemarkPlugin,
  contextualizeChatMarkdownImageSrc,
  type ChatImageMetadata,
  type ChatImageRole,
} from "../lib/chat-markdown-images";

// rehype-highlight builds a language registry on initialization. Reuse the
// transformer, while each render still owns its syntax tree and file.
const highlight = rehypeHighlight();
const sharedHighlight = () => highlight;

const keepLocalFileLinks: UrlTransform = (url, key) =>
  key === "href" && isLocalFileHref(url) ? url : defaultUrlTransform(url);

interface MarkdownRenderContext {
  readContext?: AttachmentReadContext;
  onImageClick?: (src: string, alt: string) => void;
  imageModel: ReturnType<typeof createChatMarkdownImageModel> | null;
  metadataByImage: Record<string, ChatImageMetadata>;
  onImageMetadata: (key: string, metadata: ChatImageMetadata) => void;
  openViewer: (index: number, trigger: HTMLElement) => void;
}
const MarkdownRenderContext = createContext<MarkdownRenderContext | null>(null);

function ContextualImage({ src, alt }: { src?: string; alt?: string }) {
  const context = useContext(MarkdownRenderContext)!;
  const imageSrc = src ? contextualizeChatMarkdownImageSrc(src, context.readContext) : src;
  return <MarkdownImage src={imageSrc} alt={alt ?? ""} onOpen={context.onImageClick
    ? (openedSrc, openedAlt) => context.onImageClick!(src ?? openedSrc, openedAlt) : undefined} />;
}

function ChatImageRun({ children, node, ...props }: HTMLAttributes<HTMLDivElement> & { node?: unknown }) {
  void node;
  const context = useContext(MarkdownRenderContext)!;
  const runIdValue = (props as Record<string, unknown>)["data-chat-image-run"];
  const runId = typeof runIdValue === "string" ? runIdValue : undefined;
  const run = runId ? context.imageModel?.runs.get(runId) : undefined;
  if (run && context.imageModel) return <ChatImageAttachments
    gallery={context.imageModel.gallery} galleryIndexes={run.galleryIndexes} role={context.imageModel.role}
    runId={run.id} metadataByImage={context.metadataByImage} onMetadata={context.onImageMetadata} onOpen={context.openViewer} />;
  return <div {...props} {...markdownBlock}>{children}</div>;
}

interface MarkdownContentProps {
  onImageClick?(src:string,alt:string):void;
  content: string;
  compact?: boolean;
  linkTone?: "default" | "onUserBubble";
  sourceLinkComponent?: NonNullable<Components["a"]>;
  enableBlockquoteCopy?: boolean;
  codeBlockLayout?: "bounded" | "document";
  chatImages?: {
    role: ChatImageRole;
    layout?: "inline" | "gallery";
    attachmentPaths?: readonly string[];
    nodeId?: string;
    representedAttachments?: readonly ChatAttachmentItem[];
    readContext?: AttachmentReadContext;
  };
}

/** 호출부가 chatImages를 렌더마다 새로 만들어도 같은 값이면 다시 파싱하지 않는다. */
function sameMarkdownProps(previous: MarkdownContentProps, next: MarkdownContentProps): boolean {
  const { chatImages: previousImages, ...previousRest } = previous;
  const { chatImages: nextImages, ...nextRest } = next;
  if (!shallow(previousRest, nextRest)) return false;
  if (!previousImages || !nextImages) return previousImages === nextImages;
  const { readContext: previousContext, ...previousFields } = previousImages;
  const { readContext: nextContext, ...nextFields } = nextImages;
  return shallow(previousFields, nextFields) && shallow(previousContext, nextContext);
}

export const MarkdownContent = memo(function MarkdownContent({
  content,
  onImageClick,
  compact = false,
  linkTone = "default",
  sourceLinkComponent,
  enableBlockquoteCopy = false,
  codeBlockLayout = "bounded",
  chatImages,
}: MarkdownContentProps) {
  const inputReadContext = chatImages?.readContext;
  const readContextId = inputReadContext && "id" in inputReadContext ? inputReadContext.id : undefined;
  const readContext = useMemo(() => inputReadContext, [inputReadContext?.type, readContextId]);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [metadataByImage, setMetadataByImage] = useState<Record<string, ChatImageMetadata>>({});
  const viewerTriggerRef = useRef<HTMLElement | null>(null);
  const viewerWasOpenRef = useRef(false);
  const attachments = useMemo(
    () => buildStructuredChatImageItems(
      chatImages?.attachmentPaths,
      chatImages?.nodeId,
      readContext,
      chatImages?.representedAttachments,
    ),
    [chatImages?.attachmentPaths, chatImages?.nodeId, readContext, chatImages?.representedAttachments],
  );
  const imageModel = useMemo(
    () => chatImages && !onImageClick
      ? createChatMarkdownImageModel(
        chatImages.role,
        attachments,
        chatImages.representedAttachments,
        readContext,
      )
      : null,
    [attachments, readContext, chatImages?.representedAttachments, chatImages?.role, onImageClick],
  );
  const openViewer = useCallback((index: number, trigger: HTMLElement) => {
    viewerTriggerRef.current = trigger;
    setViewerIndex(index);
  }, []);
  const onViewerOpenChange = useCallback((open: boolean) => {
    if (!open) setViewerIndex(null);
  }, []);
  const onViewerIndexChange = useCallback((index: number) => setViewerIndex(index), []);
  const onImageMetadata = useCallback((key: string, metadata: ChatImageMetadata) => {
    setMetadataByImage(current => current[key] ? current : { ...current, [key]: metadata });
  }, []);

  useEffect(() => {
    if (viewerWasOpenRef.current && viewerIndex === null) {
      const trigger = viewerTriggerRef.current;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    }
    viewerWasOpenRef.current = viewerIndex !== null;
  }, [viewerIndex]);

  const remarkPlugins = useMemo(
    () => imageModel
      ? [remarkGfm, remarkBreaks, createChatMarkdownImageRemarkPlugin(imageModel, chatImages?.layout !== "inline")]
      : [remarkGfm, remarkBreaks],
    [imageModel, chatImages?.layout],
  );
  const codeComponent = useMemo(() => createCopyableCodeBlock(compact, codeBlockLayout), [compact, codeBlockLayout]);
  const quoteComponent = useMemo(() => createCopyableBlockquote(compact), [compact]);
  const anchorComponent = useMemo(() => readContext
    ? createAnchorComponent(linkTone === "onUserBubble" ? userBubbleAnchorClass : defaultAnchorClass, readContext)
    : undefined, [linkTone, readContext]);
  const selectedComponents = useMemo(() => {
    const baseComponents = linkTone === "onUserBubble"
      ? compact ? compactUserBubbleComponents : userBubbleComponents
      : compact ? compactComponents : components;
    return {
      ...baseComponents,
      pre: codeComponent,
      ...(onImageClick || readContext ? { img: ContextualImage } : {}),
      ...(imageModel ? { div: ChatImageRun } : {}),
      ...(enableBlockquoteCopy ? { blockquote: quoteComponent } : {}),
      ...(sourceLinkComponent || anchorComponent ? { a: sourceLinkComponent ?? anchorComponent } : {}),
    };
  }, [anchorComponent, codeComponent, compact, enableBlockquoteCopy, Boolean(imageModel), linkTone, Boolean(onImageClick), quoteComponent, Boolean(readContext), sourceLinkComponent]);

  const viewerCanOpen = imageModel !== null && viewerIndex !== null && imageModel.gallery[viewerIndex] !== undefined;

  // 감싸는 요소 없이 블록을 그대로 낸다. 공용 줄바꿈 표식은 블록마다 붙어 있어
  // (markdownBlock) 마크다운 앞뒤에 형제가 있어도 first:/last: 판정이 main과 같다.
  return (
    <>
      <MarkdownRenderContext.Provider value={{ readContext, onImageClick, imageModel, metadataByImage, onImageMetadata, openViewer }}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={[sharedHighlight]}
        components={selectedComponents}
        urlTransform={keepLocalFileLinks}
      >
        {content}
      </ReactMarkdown>
      </MarkdownRenderContext.Provider>
      {imageModel && viewerCanOpen && (
        <ChatImageViewer
          gallery={imageModel.gallery}
          index={viewerIndex!}
          metadataByImage={metadataByImage}
          onOpenChange={onViewerOpenChange}
          onIndexChange={onViewerIndexChange}
        />
      )}
    </>
  );
}, sameMarkdownProps);
