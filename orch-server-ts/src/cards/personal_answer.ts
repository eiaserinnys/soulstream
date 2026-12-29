import { CARD_QUESTION_TEXT_MAX } from "@soulstream/mcp-contract";
import { recordChange, type AuditEntry } from "../audit/audit_writer.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { identify } from "../mcp/identify.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import type { SearchDependencies } from "../search/team_search.js";
import { askPrefix } from "../session/steering_delivery_invoker.js";
import { multiUserState } from "../settings/multi_user.js";
import type { CardQuestionAnswerInput } from "./card_question_rules.js";
import type { CardRow, FolderActorParams, RepositorySql } from "./control_plane/card_types.js";

const messages = {
  en: {
    prompt:
      "Use only information shared by both people. If nothing shared answers the question, call ask_person once. If accepted, reply only that nothing shared answers, the person was asked, and an answer may or may not come. If refused, relay the refusal.",
    failed: "The person could not be asked.",
    title: "A colleague has a question.",
    first: "What do you want to answer?",
    decline: "Don't answer",
    preview: "Confirm your answer",
    confirm: "Send this answer to @?",
    send: "Send",
    restart: "Start over",
    denied: "This question is unavailable for drafting.",
    waiting: "A draft is waiting. Type a new answer or choose Start over.",
    ready: "Draft ready. The person must press Send.",
    cancel: "Don't send",
    approved: "Approved by @",
    private: "Ask from your own private assistant.",
    unavailable: "This session cannot receive a private answer right now. Try again later.",
    disabled: "Multi-user features and both accounts must be enabled.",
    receiver: "Only the person originally asked can answer in their own home.",
    changed: "This question has changed or closed. Nothing was sent.",
    extra: "Choose Send without adding text. To edit, type a new answer separately.",
    long: "The answer is too long to preview. Shorten it and try again.",
  },
  ko: {
    prompt:
      "두 사람이 공유한 정보만 사용하세요. 답을 찾지 못하면 ask_person을 한 번 호출하세요. 접수되면 공유 정보에서 답을 찾지 못해 당사자에게 물었으며 답이 올 수도 있고 오지 않을 수도 있다는 말만 하세요. 거절되면 거절 사유를 전하세요.",
    failed: "당사자에게 질문을 보내지 못했습니다.",
    title: "동료가 질문을 보냈습니다.",
    first: "어떻게 답하시겠어요?",
    decline: "답하지 않기",
    preview: "답변 확인",
    confirm: "@님에게 이 답변을 보낼까요?",
    send: "보내기",
    restart: "처음부터 다시",
    denied: "이 질문에는 초안을 작성할 수 없습니다.",
    waiting: "초안이 있습니다. 새 답변을 입력하거나 처음부터 다시를 선택하세요.",
    ready: "초안을 작성했습니다. 본인이 보내기를 눌러야 합니다.",
    cancel: "보내지 않기",
    approved: "@님이 승인한 답변",
    private: "본인의 비공개 도우미에서 질문해 주세요.",
    unavailable: "지금은 이 세션에서 비공개 답변을 받을 수 없습니다. 나중에 다시 시도하세요.",
    disabled: "다중 사용자 기능과 두 계정이 모두 활성화되어야 합니다.",
    receiver: "처음 질문을 받은 사람만 본인 홈에서 답할 수 있습니다.",
    changed: "질문이 바뀌었거나 닫혀서 보내지 않았습니다.",
    extra: "글을 덧붙이지 않고 보내기를 누르세요. 수정하려면 새 답변을 따로 입력하세요.",
    long: "답변이 너무 길어 미리 볼 수 없습니다. 줄여서 다시 시도하세요.",
  },
  ja: {
    prompt:
      "両者が共有する情報だけを使ってください。答えが見つからなければ ask_person を一度呼んでください。受理されたら、共有情報に答えがなく本人に質問したこと、返事が来るとは限らないことだけを伝えてください。拒否されたらその理由を伝えてください。",
    failed: "本人に質問を送れませんでした。",
    title: "同僚から質問が届きました。",
    first: "どう答えますか？",
    decline: "回答しない",
    preview: "回答の確認",
    confirm: "@ にこの回答を送りますか？",
    send: "送信",
    restart: "やり直す",
    denied: "この質問には下書きを作成できません。",
    waiting: "下書きがあります。新しい回答を入力するか、やり直すを選んでください。",
    ready: "下書きができました。本人が送信を押してください。",
    cancel: "送信しない",
    approved: "@ が承認した回答",
    private: "自分専用の非公開アシスタントから質問してください。",
    unavailable: "このセッションは今、非公開の回答を受け取れません。後でもう一度お試しください。",
    disabled: "マルチユーザー機能と両方のアカウントを有効にしてください。",
    receiver: "最初に質問を受けた本人だけが自分のホームで回答できます。",
    changed: "質問が変更されたか閉じられたため、送信しませんでした。",
    extra: "文字を追加せずに送信を選んでください。編集するには別の回答を入力してください。",
    long: "回答が長すぎてプレビューできません。短くしてください。",
  },
  "zh-Hans": {
    prompt:
      "只使用双方共享的信息。找不到答案时，调用一次 ask_person。如果成功，只说明共享信息中没有答案、已询问本人、对方不一定会回复。如果被拒绝，请转达原因。",
    failed: "无法向本人提问。",
    title: "一位同事发来了问题。",
    first: "您想如何回答？",
    decline: "不回答",
    preview: "确认回答",
    confirm: "将此回答发送给 @ 吗？",
    send: "发送",
    restart: "重新开始",
    denied: "无法为这个问题起草回答。",
    waiting: "已有草稿。请输入新回答或选择重新开始。",
    ready: "草稿已就绪。必须由本人点击发送。",
    cancel: "不发送",
    approved: "@ 已批准的回答",
    private: "请通过您自己的私人助手提问。",
    unavailable: "此会话目前无法接收私人回答。请稍后重试。",
    disabled: "请启用多用户功能和双方的账号。",
    receiver: "只有最初收到问题的人才能在自己的主页中回答。",
    changed: "问题已更改或关闭。未发送任何内容。",
    extra: "请直接选择发送，不要添加文字。如需修改，请单独输入新回答。",
    long: "回答太长，无法预览。请缩短后重试。",
  },
};
type Language = keyof typeof messages;
function languageOf(value: unknown): Language {
  return value === "ko" || value === "ja" || value === "zh-Hans" ? value : "en";
}
export function personalAnswerCopy(language?: string) {
  return messages[languageOf(language)];
}
type Link = { run: string; caller: string; asker: string; receiver: string; language: Language; name: string };
export type PersonalQuestion = { title: string; text: string; options: string[]; previous?: string };
export type PersonalRequest = {
  link: Link;
  folderId: string;
  request: string;
  copy: typeof messages.en;
  first: PersonalQuestion;
};
export type PersonalDecision =
  | { kind: "draft"; draft: PersonalQuestion }
  | { kind: "decline" }
  | { kind: "send"; delivery: { sessionId: string; deliveryId: string; text: string }; link: Link };
export class AnswerRefusal extends Error {
  readonly statusCode = 422;
  readonly code = "INVALID_CARD_REQUEST";
  constructor(
    message: string,
    readonly entry: AuditEntry,
  ) {
    super(message);
  }
}

function audit(link: Link, outcome: string): AuditEntry {
  return {
    action: "ask_person." + outcome,
    channel: "system",
    userId: link.receiver,
    subjectUserId: link.asker,
    requestId: "ask-answer:" + link.run,
  };
}
function refuse(link: Link, reason: keyof typeof messages.en): never {
  throw new AnswerRefusal(messages[link.language][reason], { ...audit(link, "refused"), reason });
}
export function refuseRepeatedAnswer(decision: Extract<PersonalDecision, { kind: "send" }>): never {
  refuse(decision.link, "changed");
}
async function checkPrivate(sql: RepositorySql | SqlClient, link: Link) {
  if (!(await multiUserState(sql as unknown as LivePostgresSql, true)).enabled) refuse(link, "disabled");
  const identity = await identify({ sql } as SearchDependencies, link.caller);
  if (!("id" in identity) || identity.id !== link.asker) refuse(link, "private");
}
export function literal(text: string) {
  const fence = "`".repeat(1 + Array.from(text.matchAll(/`+/g)).reduce((n, m) => Math.max(n, m[0].length), 2));
  return [fence, text, fence].join("\n");
}
function label(name: string, email: string) {
  return [name, email]
    .filter(Boolean)
    .join(", ")
    .replace(/[\r\n]/g, " ");
}

export async function preparePersonalQuestion(sql: SqlClient, run: string): Promise<PersonalRequest> {
  const [row] = await sql<
    {
      caller: string;
      asker: string;
      receiver: string;
      home: string | null;
      prompt: string;
      language: string;
      email: string;
      display_name: string;
      disabled: boolean;
    }[]
  >`
    SELECT s.caller_session_id AS caller,a.id AS asker,b.id AS receiver,f.id AS home,s.prompt,
      p.prefs->>'language' AS language,a.email,a.display_name,a.disabled OR b.disabled AS disabled
    FROM steering_launch_invokers m JOIN sessions s ON s.session_id=${run}
    JOIN users a ON a.id=COALESCE(m.user_ids[2],s.created_by_user_id)
    JOIN users b ON b.id=m.user_ids[1]
    LEFT JOIN folders f ON f.id=s.folder_id AND f.kind='home' AND f.home_user_id=b.id
    LEFT JOIN user_preferences p ON p.email=b.email
    WHERE m.launch_kind='session' AND m.launch_id=${askPrefix + run}`;
  if (!row?.caller) throw new Error("Missing ask run");
  const language = languageOf(row.language);
  const copy = messages[language];
  const link: Link = {
    run,
    caller: row.caller,
    asker: row.asker,
    receiver: row.receiver,
    language,
    name: label(row.display_name, row.email),
  };
  if (!row.home) refuse(link, "receiver");
  if (row.disabled) refuse(link, "disabled");
  await checkPrivate(sql, link);
  const marker = "\nQuoted question:\n";
  const start = row.prompt.lastIndexOf(marker);
  const lines = row.prompt.slice(start + marker.length).split("\n");
  if (start < 0 || lines.some((line) => !line.startsWith("> "))) refuse(link, "changed");
  const question = lines.map((line) => line.slice(2)).join("\n");
  return {
    link,
    folderId: row.home,
    copy,
    request: literal(link.name) + "\n\n" + literal(question),
    first: {
      title: copy.first,
      text: copy.first + "\n\n" + literal([...question].slice(0, 240).join("")),
      options: [copy.decline],
    },
  };
}

function preview(link: Link, answer: string, previous: string): PersonalQuestion {
  const copy = messages[link.language];
  // The display name is untrusted Markdown too.
  const recipient = link.name.replace(/[\\`*_{}[\]()<>!~|]/g, "\\$&");
  const text = copy.confirm.replace("@", () => recipient) + "\n\n" + literal(answer);
  if ([...text].length > CARD_QUESTION_TEXT_MAX) refuse(link, "long");
  return { title: copy.preview, text, options: [copy.send, copy.cancel, copy.restart], previous };
}

// Only a system creation operation binds a card to a run. Neither editable card
// fields nor the submitted choice carry the destination or the outgoing text.
export async function personalAnswer(
  sql: RepositorySql,
  card: CardRow,
  input: FolderActorParams & CardQuestionAnswerInput,
  checkTurn?: (session: string, receiver: string) => Promise<void>,
): Promise<PersonalDecision | null> {
  const [creation] = await sql<{ link: Link; folder_id: string }[]>`
    SELECT payload_json->'personalAnswer' AS link,folder_id FROM folder_operations
    WHERE target_kind='card' AND target_id=${card.id} AND operation_type='create_card'
      AND actor_kind='system' AND idempotency_key='ask-answer:' || (payload_json->'personalAnswer'->>'run')`;
  if (!creation) return null;
  const { link } = creation;
  const copy = messages[link.language];
  const [people] = await sql<{ email: string; display_name: string; disabled: boolean; home: string }[]>`
    SELECT b.email,b.display_name,a.disabled OR b.disabled AS disabled,f.home_user_id AS home
    FROM users a JOIN users b ON b.id=${link.receiver} JOIN folders f ON f.id=${card.folder_id}
    WHERE a.id=${link.asker} AND f.kind='home' FOR SHARE OF a,b,f`;
  if (
    !people ||
    input.actorKind !== "user" ||
    input.actorSessionId ||
    input.oauthClient ||
    input.ownedAgent ||
    input.auditChannel === "mcp" ||
    !input.actorUserId ||
    ![people.email, link.receiver].includes(input.actorUserId) ||
    card.folder_id !== creation.folder_id ||
    people.home !== link.receiver ||
    card.assignee_user_id !== link.receiver ||
    card.assignee_session_id ||
    card.review_session_id
  )
    refuse(link, "receiver");
  const [question] = await sql<{ previous: string | null; answer: string | null; text: string }[]>`
    SELECT op.payload_json->>'previous' AS previous,prior.answer,q.text FROM card_questions q
    JOIN folder_operations op ON op.target_id=q.card_id AND op.actor_kind='system'
      AND op.operation_type='ask_card_question' AND op.idempotency_key='ask-preview:' || q.id
      AND op.payload_json->>'question_id'=q.id AND op.payload_json->>'text'=q.text
    LEFT JOIN card_questions prior ON prior.card_id=q.card_id AND prior.id=op.payload_json->>'previous'
    WHERE q.id=${input.questionId} AND q.card_id=${card.id} AND q.session_id IS NULL
      AND q.revision=1 AND q.revised_at IS NULL AND q.answer IS NULL AND q.withdrawn_at IS NULL`;
  if (!question || card.archived || card.status === "done" || card.status === "cancelled") refuse(link, "changed");
  if (!("mode" in input) || input.mode === "text")
    return { kind: "draft", draft: preview(link, input.answer, input.questionId) };
  if (input.mode !== "choice" || input.answer !== undefined) refuse(link, "extra");
  if (question.previous && input.option === copy.restart) {
    const [first] = await sql<{ text: string }[]>`
      SELECT payload_json->>'text' AS text FROM folder_operations
      WHERE target_kind='card' AND target_id=${card.id} AND operation_type='ask_card_question'
        AND actor_kind='system' AND idempotency_key='ask-preview:' || (payload_json->>'question_id')
        AND NOT (payload_json ? 'previous') LIMIT 1`;
    if (!first) refuse(link, "changed");
    return { kind: "draft", draft: { title: copy.first, text: first.text, options: [copy.decline] } };
  }
  if (input.option === (question.previous ? copy.cancel : copy.decline)) {
    await recordChange(sql, audit(link, "declined"));
    return { kind: "decline" };
  }
  if (
    input.option !== copy.send ||
    !question.previous ||
    !question.answer ||
    preview(link, question.answer, question.previous).text !== question.text
  )
    refuse(link, "changed");
  if (people.disabled) refuse(link, "disabled");
  // Keep the destination in this private folder until registration commits.
  const [target] = await sql`SELECT session_id FROM sessions WHERE session_id=${link.caller} FOR SHARE`;
  if (!target) refuse(link, "private");
  await checkPrivate(sql, link);
  if (!checkTurn) refuse(link, "unavailable");
  try {
    await checkTurn(link.caller, link.receiver);
  } catch {
    refuse(link, "unavailable");
  }
  await recordChange(sql, audit(link, "released"));
  return {
    kind: "send",
    link,
    delivery: {
      sessionId: link.caller,
      deliveryId: "ask-answer:" + link.run,
      text: copy.approved.replace("@", () => label(people.display_name, people.email)) + "\n\n" + question.answer,
    },
  };
}

// The card lock serializes assistant drafts with a person's answer or Send.
export async function storeAssistantDraft(sql: RepositorySql, cardId: string, session: string, text: string) {
  const who = await identify({ sql } as SearchDependencies, session);
  if (!("id" in who)) return;
  const [preferences] = await sql<{ language: string }[]>`SELECT p.prefs->>'language' AS language
    FROM users u JOIN user_preferences p ON p.email=u.email WHERE u.id=${who.id}`;
  const denied = personalAnswerCopy(preferences?.language).denied;
  if (!(await multiUserState(sql as unknown as LivePostgresSql, true)).enabled) return { error: denied };
  const [ask] = await sql`WITH RECURSIVE chain AS (
    SELECT session_id,caller_session_id FROM sessions WHERE session_id=${session}
    UNION SELECT s.session_id,s.caller_session_id FROM sessions s JOIN chain c ON s.session_id=c.caller_session_id
  ) SELECT 1 FROM chain JOIN steering_launch_invokers m ON m.launch_kind='session'
    AND m.launch_id=${askPrefix} || chain.session_id`;
  if (ask) return { error: denied };
  const [card] = await sql<{ link: Link; folder_id: string }[]>`SELECT c.folder_id,op.payload_json->'personalAnswer' AS link
    FROM cards c JOIN folder_operations op ON op.target_id=c.id AND op.folder_id=c.folder_id
    JOIN folders f ON f.id=c.folder_id AND f.kind='home' AND f.home_user_id=${who.id}
    JOIN users u ON u.id=f.home_user_id AND NOT u.disabled
    WHERE c.id=${cardId} AND c.status='blocked' AND NOT c.archived AND c.assignee_user_id=u.id
      AND c.assignee_session_id IS NULL AND c.review_session_id IS NULL
      AND op.target_kind='card' AND op.operation_type='create_card' AND op.actor_kind='system'
      AND op.idempotency_key='ask-answer:' || (op.payload_json->'personalAnswer'->>'run')
      AND op.payload_json->'personalAnswer'->>'receiver'=${who.id} FOR UPDATE OF c`;
  if (!card) return { error: denied };
  const [question] = await sql<{ id: string; previous: string | null }[]>`
    SELECT q.id,op.payload_json->>'previous' AS previous FROM card_questions q
    JOIN folder_operations op ON op.target_id=q.card_id AND op.actor_kind='system'
      AND op.operation_type='ask_card_question' AND op.idempotency_key='ask-preview:' || q.id
      AND op.payload_json->>'question_id'=q.id AND op.payload_json->>'text'=q.text
    WHERE q.card_id=${cardId} AND q.session_id IS NULL AND q.revision=1 AND q.revised_at IS NULL
      AND q.answer IS NULL AND q.withdrawn_at IS NULL FOR UPDATE OF q`;
  if (!question) return { error: denied };
  const copy = messages[card.link.language];
  if (question.previous) return { error: copy.waiting };
  const draft = preview(card.link, text, question.id);
  await sql`UPDATE card_questions SET answer=${text},answered_by=${"session:" + session},answered_at=NOW()
    WHERE id=${question.id}`;
  await recordChange(sql, { action: "draft_answer", channel: "mcp", userId: who.id, itemKind: "card", itemId: cardId });
  return { draft, message: copy.ready, folderId: card.folder_id };
}
