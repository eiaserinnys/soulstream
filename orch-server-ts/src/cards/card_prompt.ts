export type CardPromptEntry = {
    id: string;
    folder_id: string;
    number: number | null;
    title: string;
};
export type CardPromptComment = { id?: string; createdAt: Date | string; body: string };
type CardPromptDetail = {
    card: Pick<import("./control_plane/card_types.js").CardRow, "version" | "now" | "items">;
    questions: readonly Record<string, unknown>[];
};
export function buildCardStatus(detail: CardPromptDetail): string {
    const { card, questions } = detail;
    const items = card.items.map(item => `- ${item.id}. [${item.state} / ${item.check ?? "없음"}] ${item.title} (사용자 확인: ${item.confirmed ? "예" : "아니오"}${item.fixOpen > 0 ? `, 고칠 커멘트: ${item.fixOpen}` : ""})`);
    const open = questions.filter(q => q.answer === null && q.withdrawn_at === null)
        .map(q => `- ${String(q.id)}: ${String(q.title ?? "(제목 없음)")}`);
    return `## 카드 현황\n판 번호: ${card.version}${card.now ? `\n지금: ${card.now.text} (차례: ${card.now.turn})` : ""}\n${items.length ? `확인 항목:\n${items.join("\n")}` : "확인 항목: 없음"}\n${open.length ? `미답 질문:\n${open.join("\n")}` : "미답 질문: 없음"}\n요청, 인계 요약, 커멘트와 위 현황이 실려 있다. 노트와 연결 세션이 필요할 때만 get_card를 부른다. start_card_work는 위 판 번호로 부른다.`;
}
export function buildCardChildSessions(sessions: readonly Record<string, unknown>[], cardId: string, ownerId: string): string {
    const children = sessions.filter(s => s.card_id === cardId && s.caller_session_id === ownerId).slice(-5).reverse();
    if (!children.length) return "";
    return `\n\n## 이 카드로 띄운 하위 세션\n${children.map(s => `- ${String(s.session_id)} / ${String(s.agent_id)} / ${String(s.status)} / ${s.updated_at instanceof Date ? s.updated_at.toISOString() : String(s.updated_at)}`).join("\n")}`;
}
export type CardPromptInput = {
    cardId: string;
    folderId: string;
    title: string;
    detail: CardPromptDetail;
    folderName: string;
    request: string;
    brief: string;
    reason?: string | null;
    comments?: readonly CardPromptComment[];
    dependsOn?: readonly CardDependency[];
    running: readonly CardPromptEntry[];
};
export function buildCardPrompt(input: CardPromptInput, includeStatus = true): string {
    const runningCards = input.running
        .filter(c => c.folder_id === input.folderId && c.id !== input.cardId)
        .slice(0, 10);
    const running = runningCards.map(c => c.number === null ? c.title : `#${c.number} ${c.title}`).join("\n");
    const comments = input.comments?.map(comment => `- ${comment.createdAt instanceof Date ? comment.createdAt.toISOString() : comment.createdAt}${comment.id ? `\n  커멘트 ID: ${comment.id}` : ""}\n  ${comment.body}`).join("\n") ?? "";
    return `[카드 실행] 이 세션은 카드 ${input.cardId} 「${input.title}」(폴더 ${input.folderName})을 맡았다.

## 카드 도구를 쓸 때
도구가 권한 부족으로 거부하면 다른 에이전트나 세션을 통해서도 우회하지 말고, 거부된 작업과 필요한 권한을 밝혀 ask_card_question으로 카드에서 묻는다.
판 충돌(카드의 판이 바뀌었다는 거절)이 나면 get_card로 card.version을 다시 읽고 한 번 더 부른다.

${includeStatus ? `${buildCardStatus(input.detail)}\n\n` : ""}## 요청 원문
${input.request}${input.dependsOn?.map(card => `\n선행 카드: ${card.number === null ? card.id : `#${card.number}`} ${card.title}(${CARD_STATUS_LABELS[card.status]})`).join("") ?? ""}

## 인계 요약 (지금까지)
${input.brief || "(아직 없음)"}${comments ? `

## 커멘트
${comments}` : ""}${input.reason ? `

## 상태 변경 사유 (있을 때만)
${input.reason}` : ""}${runningCards.length ? `

## 같은 폴더에서 실행 중인 다른 카드
${running}` : ""}`;
}
import { CARD_STATUS_LABELS } from "@soulstream/wire-schema/card-status-labels";
import type { CardDependency } from "./card_dependencies.js";
