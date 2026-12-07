import { useTranslation } from "react-i18next";
import { cn } from "../../lib/cn";
import { memo, type ReactNode, type HTMLAttributes } from "react";
import type { ChatMessage } from "../../lib/flatten-tree";
import type { ChatAttachmentItem } from "../../lib/chat-attachment-model";
import type { AttachmentReadContext } from "@soulstream/wire-schema/attachments";
import { useChatStore } from "../../stores/chat-store-scope";
import { useAgentPortraitUrlResolver } from "../../stores/agent-portrait-store";
import { ProfileAvatar } from "../ProfileAvatar";
import { externalSenderDisplay, ExternalSenderCaption, ExternalSenderHeading } from "./externalSender";
import { MarkdownContent } from "../MarkdownContent";
import { ContextBlock } from "./ContextBlock";
import { DeliveryFailureBlock, type DeliveryFailureActions } from "./DeliveryFailureBlock";
import { MANUSCRIPT_USER_ROW_CLASS_NAME } from "./ChatManuscriptList";
import type { LlmContext } from "./hooks";
import {
  extractCallerAvatarUrl,
  pickMessageAvatarUrl,
} from "./userAvatarSelectors";

export const UserMessage = memo(function UserMessage({ msg, llmContext, header, children, attachments, representedAttachments, readContext, portraitUrl, bubbleProps, presentation = "default", deliveryFailure }: { msg: ChatMessage; llmContext?: LlmContext; header?: ReactNode; children?: ReactNode; attachments?: ReactNode; representedAttachments?: readonly ChatAttachmentItem[]; readContext?: AttachmentReadContext; portraitUrl?: string | null; bubbleProps?: HTMLAttributes<HTMLDivElement>; presentation?: "default" | "manuscript"; deliveryFailure?: DeliveryFailureActions }) {
  const { t } = useTranslation();
  // caller_info v1 (atom ed3a216d): 세션-수준 발신자 신원 avatar_url —
  // 메시지 단위 caller_info(msg.callerInfo) 부재 시 fallback. 4 source(browser/slack/agent/soul-app) 동일 entry.
  const callerAvatarUrl = useChatStore((s) =>
    extractCallerAvatarUrl(s.activeSessionSummary?.metadata),
  );
  const sessionNodeId = useChatStore((s) => s.activeSessionSummary?.nodeId);

  const isLlm = llmContext?.isLlm ?? false;
  const external = externalSenderDisplay(msg.callerInfo, t);
  const isAgent = !!msg.agentInfo && !external;

  // 에이전트 발신: agentInfo에서 이름 추출
  const agentDisplayName = isAgent
    ? msg.agentInfo!.agent_name ?? msg.agentInfo!.agent_id ?? t("ui.chat.agent")
    : null;
  const agentDisplayId = isAgent
    ? `${agentDisplayName}@${msg.agentInfo!.agent_node}`
    : null;
  const resolvePortraitUrl = useAgentPortraitUrlResolver();
  const agentPortraitUrl = isAgent && msg.agentInfo!.agent_id
    ? resolvePortraitUrl(msg.agentInfo!.agent_id)
    : null;

  // user 분기 displayName: 메시지 단위 caller_info.display_name 우선 (멀티-소스 세션 정확도 향상).
  const msgCallerDisplayName = msg.callerInfo?.display_name;
  const displayName = isAgent
    ? agentDisplayName ?? t("ui.chat.agent")
    : isLlm
      ? t("ui.chat.user")
      : (typeof msgCallerDisplayName === "string" && msgCallerDisplayName.length > 0)
        ? msgCallerDisplayName
        : t("ui.chat.user");
  const displayId = isAgent ? agentDisplayId : null;
  // user 발신 portrait: 메시지 caller_info → 세션 caller_info.
  // 첫 history fetch 시점에도 메시지 단위 caller_info가 함께 도착하므로
  // 세션-수준 metadata propagation race로 인한 미표시 결함이 해소된다 (atom ed3a216d 통합 후속 fix).
  const userPortraitUrl = external ? null : portraitUrl ?? pickMessageAvatarUrl(
    msg.callerInfo,
    callerAvatarUrl,
  );
  // hasPortrait는 ProfileAvatar 본문에서 사용되지 않는 dead prop이지만 인터페이스를 위해 유지.
  // user 발신 시 portraitUrl 존재 여부로 결정 (기존 userConfig?.hasPortrait fallback은 ProfileAvatar가 무시하므로 제거).
  const hasPortrait = isAgent ? !!agentPortraitUrl : isLlm ? false : !!userPortraitUrl;
  const manuscript = presentation === "manuscript";

  return (
    <div className={manuscript ? MANUSCRIPT_USER_ROW_CLASS_NAME : "flex justify-end gap-2 px-3 py-1.5"} data-slot="chat-message-row" data-chat-user={manuscript ? "true" : undefined} data-chat-manuscript-user-row={manuscript ? "true" : undefined} data-tree-node-id={msg.treeNodeId} data-chat-presentation={manuscript ? "manuscript" : undefined}>
      <div {...bubbleProps} data-slot="chat-message-bubble" data-chat-attachment-role={!manuscript && attachments ? "user" : undefined} className={cn(!manuscript && attachments && "chat-attachment-bubble", manuscript ? "w-full min-w-0 max-w-full text-right text-muted-foreground" : "max-w-[86%] rounded-floor bg-gradient-to-b from-[#2E96FF] to-[#0A84FF] px-3.5 py-2.5 text-white shadow-[0_8px_22px_-10px_rgb(10_132_255_/_55%)]", bubbleProps?.className)}>
        {manuscript && external && <ExternalSenderCaption sender={external} />}
        {!manuscript && (external ? <><ExternalSenderHeading sender={external} />{header}</> : header ?? <div className="mb-1 flex items-baseline justify-end gap-1.5">
          <span className="text-xs font-semibold uppercase tracking-wide text-white/75">
            {displayName}
          </span>
          {displayId && (
            <span className="text-xs text-white/55">
              {displayId}
            </span>
          )}
        </div>)}
        <div data-slot="chat-body" className={cn("chat-message-selectable text-base", manuscript ? "text-muted-foreground [line-height:1.6] [word-break:var(--locale-word-break,keep-all)] [overflow-wrap:anywhere]" : "break-words leading-snug text-white [&_code]:bg-white/15 [&_code]:text-white")}>
          {children ?? (
            <MarkdownContent
              content={msg.content}
              linkTone={manuscript ? undefined : "onUserBubble"}
              enableBlockquoteCopy
              chatImages={readContext
                ? { role: "user", layout: manuscript ? "gallery" : "inline", representedAttachments, readContext }
                : manuscript ? {
                  role: "user",
                  attachmentPaths: msg.attachmentPaths,
                  nodeId: sessionNodeId ?? msg.attachmentNodeId,
                } : undefined}
            />
          )}
        </div>
        {attachments}
        {msg.contextItems && msg.contextItems.length > 0 && (
          <ContextBlock items={msg.contextItems} variant={manuscript ? "caption" : "default"} />
        )}
        {deliveryFailure && (
          <DeliveryFailureBlock
            manuscript={manuscript}
            onRetry={deliveryFailure.onRetry}
            onRestore={deliveryFailure.onRestore}
            onDismiss={deliveryFailure.onDismiss}
          />
        )}
      </div>
      {!manuscript && <ProfileAvatar
        role="user"
        external={external ?? undefined}
        hasPortrait={hasPortrait}
        fallbackEmoji={isAgent ? "\u{1F916}" : "\u{1F464}"}
        portraitUrl={isAgent ? agentPortraitUrl : userPortraitUrl}
      />}
    </div>
  );
});
