import { errorResult, jsonResult } from "@soulstream/mcp-contract";
import { identify } from "../mcp/identify.js";
import type { McpToolHandler } from "../mcp/types.js";
import { readFolderPolicy } from "../board/folder_policy.js";
import { askPrefix } from "../session/steering_delivery_invoker.js";
import { multiUserState } from "../settings/multi_user.js";
import { AnswerRefusal, literal, type PersonalQuestion } from "../cards/personal_answer.js";
import type { CardRow, FolderActorParams, RepositorySql } from "../cards/control_plane/card_types.js";
import type { CardControlPlaneService } from "../cards/card_control_plane_service.js";
import { boardAuditActor } from "../audit/board_audit_actor.js";
import { recordChange } from "../audit/audit_writer.js";
import { cardAccess } from "./card_access.js";
import { newSuggestion, readPlace } from "./suggestions.js";
import { createKnowledge, type SuggestionAtom } from "./suggestion_answer.js";
import { placement, isDirectPerson, QuestionError } from "./questions.js";

const messages = {
  en: {
    question: "Save this answer?",
    direct: "Save uses this card’s text. It will be saved directly.",
    suggest: "Save uses this card’s text. It will be sent as a suggestion to someone who can edit there.",
    title: "Title",
    place: "Place",
    save: "Save",
    decline: "Don't save",
    waiting: "The person needs to decide.",
    denied: "Cannot offer this answer.",
    changed: "Choose Don't save and ask for a new offer.",
    retry: "Temporarily unavailable. Try Save again.",
    uncertain: "Check the place first. The card may already exist.",
  },
  ko: {
    question: "이 답변을 저장할까요?",
    direct: "저장하면 이 카드의 본문이 바로 저장됩니다.",
    suggest: "저장하면 이 카드의 본문이 편집할 수 있는 사람에게 제안으로 전송됩니다.",
    title: "제목",
    place: "위치",
    save: "저장",
    decline: "저장 안 함",
    waiting: "사용자가 결정해야 합니다.",
    denied: "이 답변의 저장을 제안할 수 없습니다.",
    changed: "저장 안 함을 선택하고 새 제안을 요청하세요.",
    retry: "일시적으로 저장할 수 없습니다. 저장을 다시 눌러 주세요.",
    uncertain: "이미 저장됐을 수 있습니다. 먼저 해당 위치를 확인하세요.",
  },
  ja: {
    question: "この回答を保存しますか？",
    direct: "保存するとこのカードの本文が直接保存されます。",
    suggest: "保存するとこのカードの本文が編集できる人に提案として送られます。",
    title: "タイトル",
    place: "場所",
    save: "保存",
    decline: "保存しない",
    waiting: "本人の判断が必要です。",
    denied: "この回答の保存を提案できません。",
    changed: "「保存しない」を選び、新しい提案を依頼してください。",
    retry: "一時的に保存できません。もう一度「保存」を選んでください。",
    uncertain: "すでに保存された可能性があります。先に場所を確認してください。",
  },
  "zh-Hans": {
    question: "保存此回答？",
    direct: "选择保存会直接保存此卡片的正文。",
    suggest: "选择保存会将此卡片的正文作为建议发送给有编辑权限的人。",
    title: "标题",
    place: "位置",
    save: "保存",
    decline: "不保存",
    waiting: "需要本人决定。",
    denied: "无法提议保存此回答。",
    changed: "请选择“不保存”并请求新的提议。",
    retry: "暂时无法保存。请再次选择“保存”。",
    uncertain: "可能已经保存。请先检查该位置。",
  },
} as const;
type Language = keyof typeof messages;
type Binding = {
  title: string;
  user: string;
  source: string;
  node: string;
  card: string;
  name: string;
  direct: boolean;
  language: Language;
};
export type Offer = { offer: Binding; first: PersonalQuestion };
type Atom = NonNullable<ReturnType<SuggestionAtom>>;
class AtomUnavailable extends Error {}

async function inspect(deps: Atom, user: string, node: string) {
  const sql = await deps.sql();
  if (!(await multiUserState(sql)).enabled) return;
  const config = await deps.config();
  const url = config.atom_server_url.trim().replace(/\/+$/, "");
  if (!config.atom_enabled || !url || !deps.issuer) return;
  const place = await readPlace(deps, user, node, () => {
    throw new AtomUnavailable();
  });
  if (!place || place.linked) return;
  const rights = await cardAccess(sql, url, deps.issuer, [place.card]);
  if (rights === "Atom unavailable.") throw new AtomUnavailable();
  if (typeof rights === "string" || !rights.readers.has(user)) return;
  const direct = rights.writers.has(user);
  if (!direct) {
    const [knowledge] = await sql<
      { id: string; is_admin: boolean }[]
    >`SELECT f.id,u.is_admin FROM folders f JOIN users u ON u.id=${user} WHERE f.kind='knowledge' AND NOT f.archived`;
    if (!knowledge || (!knowledge.is_admin && !(await readFolderPolicy(sql, user)).allows(knowledge.id, "use"))) return;
  }
  return {
    place,
    direct,
    suggestionTarget: direct ? undefined : await placement(sql, null, rights.readers, rights.writers),
  };
}

export async function personalCaller(
  options: Parameters<McpToolHandler>[0],
  ctx: Parameters<McpToolHandler>[2],
  known: (id: string) => void,
) {
  const session = ctx.callerSessionId,
    deps = options.librarian;
  if (
    !session ||
    ctx.principal !== "internal" ||
    ctx.systemCaller ||
    ctx.ownedAgent ||
    ctx.oauthPerson ||
    ctx.externalCaller ||
    !options.teamSearch ||
    !deps?.config ||
    !deps.issuer
  )
    return null;
  const who = await identify(options.teamSearch, session);
  if (!("id" in who)) return null;
  const user = who.id;
  known(user);
  const sql = await deps.sql();
  const [person] = await sql<
    { id: string; lang: string; is_admin: boolean }[]
  >`SELECT f.id,p.prefs->>'language' AS lang,u.is_admin FROM users u
 JOIN folders f ON f.kind='home' AND f.home_user_id=u.id AND NOT f.archived
 LEFT JOIN user_preferences p ON p.email=u.email WHERE u.id=${user} AND NOT u.disabled`;
  if (!person) return null;
  let language: Language = "en";
  if (person.lang === "ko" || person.lang === "ja" || person.lang === "zh-Hans") language = person.lang;
  const [assistant] = await sql`WITH RECURSIVE chain AS (
 SELECT session_id,caller_session_id FROM sessions WHERE session_id=${session}
 UNION SELECT s.session_id,s.caller_session_id FROM sessions s JOIN chain c ON c.caller_session_id=s.session_id)
 SELECT 1 FROM sessions s WHERE s.session_id=${session}
 AND s.agent_owner_user_id=${user} AND s.pas_kind IN ('main','extra')
 AND NOT EXISTS(SELECT 1 FROM chain JOIN steering_launch_invokers m ON m.launch_kind='session' AND m.launch_id=${askPrefix} || chain.session_id)`;
  if (!assistant) return null;
  const others = await sql<{ id: string }[]>`SELECT id FROM users WHERE NOT disabled AND NOT is_admin AND id<>${user}`;
  for (const other of others) if ((await readFolderPolicy(sql, other.id)).allows(person.id, "view")) return null;
  return { user, sql, person, language, deps, config: deps.config };
}

export const offerKnowledge: McpToolHandler = async (options, args, ctx) => {
  let user: string | undefined;
  let language: Language = "en";
  const deny = (message: string = messages[language].denied) => {
    options.audit?.recordRefusal?.({ action: "knowledge.refused", channel: "mcp", userId: user });
    return errorResult(message);
  };
  try {
    const caller = await personalCaller(options, ctx, (id) => {
      user = id;
    });
    if (!caller) return deny();
    const { sql, person, deps } = caller;
    user = caller.user;
    language = caller.language;
    const { card_id: source, place_node_id: node, title, body, reason } = args;
    if (
      typeof source !== "string" ||
      typeof node !== "string" ||
      typeof title !== "string" ||
      !title.trim() ||
      title.length > 50 ||
      typeof body !== "string" ||
      !body.trim() ||
      typeof reason !== "string" ||
      !reason.trim() ||
      [...reason].length > 500
    )
      return deny();
    const request = body + "\n\n[/?card=" + source + "](/?card=" + source + ")";
    if ([...request].length > 8000) return deny();
    const [card] = await sql<
      { folder_id: string }[]
    >`SELECT folder_id FROM cards WHERE id=${source} AND created_by_user_id=${user} AND status='done' AND NOT archived`;
    if (!card || (!person.is_admin && !(await readFolderPolicy(sql, user)).allows(card.folder_id, "view")))
      return deny();
    const target = await inspect({ sql: deps.sql, config: caller.config, issuer: deps.issuer }, user, node);
    const service = await options.cards.cardServiceProvider?.();
    if (!target || !service) return deny();
    const {
      direct,
      place: { card: id, name },
    } = target;
    const m = messages[language];
    await service.createOffer(person.id, request, reason, {
      offer: { title, user, source, node, card: id, name, direct, language },
      first: {
        title: m.question,
        text: [direct ? m.direct : m.suggest, m.title, literal(title), m.place, literal(name), node].join("\n"),
        options: [m.save, m.decline],
      },
    });
    return jsonResult({ message: m.waiting });
  } catch (error) {
    return deny(error instanceof QuestionError ? error.message : undefined);
  }
};

export async function reserveOffer(sql: RepositorySql, b: Binding, id: string) {
  // The home folder is locked by createCardMutation.
  const rows = await sql`SELECT op.payload_json->'offer'->>'source' AS source FROM folder_operations op
 JOIN cards c ON c.id=op.target_id JOIN card_questions q ON q.card_id=c.id
 WHERE op.operation_type='create_card' AND op.actor_kind='system' AND op.payload_json->'offer'->>'user'=${b.user}
 AND NOT c.archived AND c.status NOT IN ('done','cancelled') AND q.answer IS NULL AND q.withdrawn_at IS NULL`;
  if (rows.length >= 3 || rows.some((r) => r.source === b.source)) throw Error("Offer limit");
  await recordChange(sql, {
    action: "knowledge.offered",
    channel: "mcp",
    itemKind: "card",
    itemId: id,
    userId: b.user,
    reason: [b.source, b.node, b.card].join(" "),
  });
}

export async function answerOffer(
  sql: RepositorySql,
  committed: RepositorySql,
  card: CardRow,
  actor: FolderActorParams & { questionId: string },
  choice: string | null,
  getAtom: SuggestionAtom | undefined,
  service: CardControlPlaneService,
) {
  const [original] = await sql<
    { binding: Binding; title: string; request: string; brief: string }[]
  >`SELECT op.payload_json->'offer' AS binding,op.payload_json->>'title' AS title,op.payload_json->>'request' AS request,op.payload_json->>'brief' AS brief
 FROM folder_operations op JOIN card_questions q ON q.card_id=op.target_id
 JOIN folder_operations a ON a.target_kind='card' AND a.target_id=q.card_id AND a.actor_kind='system' AND a.operation_type='ask_card_question'
 AND a.idempotency_key='ask-preview:'||q.id AND a.payload_json->>'text'=q.text
 WHERE op.target_kind='card' AND op.target_id=${card.id} AND op.operation_type='create_card' AND op.actor_kind='system' AND op.payload_json->'offer' IS NOT NULL
 AND q.id=${actor.questionId} AND q.revised_at IS NULL AND q.revision=1 AND q.session_id IS NULL`;
  if (!original) return false;
  const b = original.binding,
    m = messages[b.language];
  const audit = {
    ...(await boardAuditActor(sql, actor)),
    channel: actor.auditChannel ?? "web",
    itemKind: "card" as const,
    itemId: card.id,
  };
  function reject(message: string = m.changed): never {
    throw new AnswerRefusal(message, {
      ...audit,
      action: "knowledge.refused",
      subjectUserId: audit.userId !== b.user || !isDirectPerson(actor) ? b.user : undefined,
      reason: b.node,
    });
  }
  const [person] = await sql<
    { email: string }[]
  >`SELECT u.email FROM users u JOIN folders f ON f.home_user_id=u.id AND f.kind='home' AND NOT f.archived
 WHERE u.id=${b.user} AND NOT u.disabled AND u.email=${actor.actorUserId ?? null} AND f.id=${card.folder_id}`;
  if (
    !person ||
    !isDirectPerson(actor) ||
    card.assignee_user_id !== b.user ||
    card.archived ||
    card.status !== "blocked" ||
    !("mode" in actor) ||
    actor.mode !== "choice" ||
    (choice !== m.save && choice !== m.decline)
  )
    reject();
  let action = "declined",
    result = "";
  if (choice === m.save) {
    const deps = getAtom?.();
    if (!deps || original.title !== card.title || original.request !== card.request || original.brief !== card.brief)
      reject();
    const current = await inspect(deps, b.user, b.node).catch((error: unknown) => {
      if (error instanceof AtomUnavailable) reject(m.retry);
      if (error instanceof QuestionError) reject(error.message);
      throw error;
    });
    if (!current || current.direct !== b.direct || current.place.name !== b.name || current.place.card !== b.card)
      reject();
    if (b.direct) {
      const [attempt] =
        await committed`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_kind)
 VALUES(${"offer-attempt:" + card.id},${card.folder_id},'card',${card.id},'offer_attempt','system') ON CONFLICT(id) DO NOTHING RETURNING id`;
      if (!attempt) reject(m.uncertain);
      result = await createKnowledge(deps, b.user, b.node, b.title, card.request, "reusable_knowledge").catch(() =>
        reject(m.uncertain),
      );
      action = "saved";
    } else {
      const target = current.suggestionTarget ?? reject();
      const suggestion = await service
        .createSuggestion(
          target.folderId,
          person.email,
          "Review a knowledge suggestion",
          card.request,
          card.brief,
          newSuggestion(b.user, b.node, b.title, b.card, b.name),
          "offer-suggestion:" + card.id,
        )
        .catch((error: unknown) => reject(error instanceof QuestionError ? error.message : m.retry));
      result = suggestion.operation.target_id;
      action = "suggested";
    }
  }
  await recordChange(sql, {
    ...audit,
    action: "knowledge." + action,
    reason: [b.source, b.node, b.card, result].join(" ").trim(),
  });
  return true;
}
