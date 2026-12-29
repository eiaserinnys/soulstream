import { errorResult, jsonResult } from "@soulstream/mcp-contract";
import type { McpToolHandler } from "../mcp/types.js";
import { personalCaller } from "./offer.js";
import { readFolderPolicy } from "../board/folder_policy.js";
import type { RepositorySql, SqlClient, CardRow, FolderActorParams } from "../cards/control_plane/card_types.js";
import type { CardControlPlaneService } from "../cards/card_control_plane_service.js";
import { AnswerRefusal, type PersonalQuestion } from "../cards/personal_answer.js";
import { boardAuditActor } from "../audit/board_audit_actor.js";
import { recordChange } from "../audit/audit_writer.js";
import { checkTeam, type Checks } from "./eligibility.js";
import { isDirectPerson, placement, QuestionError } from "./questions.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { randomUUID } from "node:crypto";

const messages = {
  en: {
    unavailable: "Knowledge is unavailable or you no longer have use access.",
    ask: "Ask the team",
    decline: "Don't ask",
    share: "Colleagues will see this question with your name.",
    waiting: "Prepared a private question for your approval.",
    deny: "This question cannot be prepared here.",
    limit: "You already have five open questions.",
    daily: "Today's ten checks have been used. Try tomorrow.",
    retry: "Could not post the question. Press again.",
    limited: "There may be an answer in a limited area.",
    reply: "Your typed answer goes to the asker as written.",
    no: "Can't share",
    all: "Ask everyone",
    none: "Nobody could answer.",
    title: "Team question",
    closed: "The original question is closed or unavailable. Your reply was not sent.",
    changed: "This action is unavailable. Check the card and your access.",
  },
  ko: {
    unavailable: "지식 폴더를 사용할 수 없거나 사용 권한이 없습니다.",
    ask: "팀에 묻기",
    decline: "묻지 않기",
    share: "동료에게 이름과 함께 이 질문이 보입니다.",
    waiting: "확인할 질문을 개인 카드에 준비했습니다.",
    deny: "여기서는 질문을 준비할 수 없습니다.",
    limit: "열린 질문이 이미 다섯 개입니다.",
    daily: "오늘 확인 횟수 열 번을 모두 썼습니다. 내일 다시 시도하세요.",
    retry: "질문을 보내지 못했습니다. 다시 눌러 주세요.",
    limited: "제한된 영역에 답이 있을 수 있습니다.",
    reply: "입력한 답이 질문자에게 그대로 전달됩니다.",
    no: "공유 불가",
    all: "모두에게 묻기",
    none: "아무도 답하지 못했습니다.",
    title: "팀 질문",
    closed: "원래 질문이 닫혔거나 사용할 수 없어 답변을 보내지 못했습니다.",
    changed: "카드와 접근 권한을 확인해 주세요.",
  },
  ja: {
    unavailable: "ナレッジが利用できないか、利用権限がありません。",
    ask: "チームに聞く",
    decline: "聞かない",
    share: "同僚に名前と質問が表示されます。",
    waiting: "確認用の質問を個人カードに用意しました。",
    deny: "ここでは質問を準備できません。",
    limit: "未完了の質問がすでに5件あります。",
    daily: "本日の確認は10回までです。明日お試しください。",
    retry: "質問を送信できませんでした。もう一度押してください。",
    limited: "制限された領域に答えがあるかもしれません。",
    reply: "入力した回答はそのまま質問者に届きます。",
    no: "共有できない",
    all: "全員に聞く",
    none: "回答できる人はいませんでした。",
    title: "チームへの質問",
    closed: "元の質問が終了したか利用できないため、回答は送信されませんでした。",
    changed: "カードとアクセス権を確認してください。",
  },
  "zh-Hans": {
    unavailable: "知识库不可用或你没有使用权限。",
    ask: "询问团队",
    decline: "不问",
    share: "同事将看到你的姓名和问题。",
    waiting: "已在私人卡片上准备好问题，请确认。",
    deny: "无法在此准备问题。",
    limit: "已有五个未完成的问题。",
    daily: "今天的十次检查已用完。请明天再试。",
    retry: "未能发送问题。请再按一次。",
    limited: "受限区域中可能有答案。",
    reply: "输入的回答将原样发送给提问者。",
    no: "无法分享",
    all: "询问所有人",
    none: "没有人能回答。",
    title: "团队问题",
    closed: "原问题已关闭或不可用，未发送你的回答。",
    changed: "请检查卡片及访问权限。",
  },
};
type Binding = { user: string; language: keyof typeof messages; privateId?: string; folder: string; editor?: string };
export type Team = { team: Binding; first: PersonalQuestion };
export type TeamDeps = Checks & { sql: () => Promise<LivePostgresSql>; issuer: string };

async function knowledge(sql: RepositorySql, user: string) {
  const [row] = await sql<
    { id: string; name: string; is_admin: boolean }[]
  >`SELECT f.id,COALESCE(NULLIF(u.display_name,''),u.email) AS name,u.is_admin FROM folders f JOIN users u ON u.id=${user} AND NOT u.disabled WHERE f.kind='knowledge' AND NOT f.archived AND EXISTS(SELECT 1 FROM system_settings WHERE setting_key='multi_user' AND value->>'enabled'='true')`;
  return row && (row.is_admin || (await readFolderPolicy(sql, user)).allows(row.id, "use")) ? row : null;
}
export const askTeam: McpToolHandler = async (options, args, ctx) => {
  let user: string | undefined;
  let m = messages.en;
  const deny = (message = m.deny) => {
    options.audit?.recordRefusal?.({ action: "team.refused", channel: "mcp", userId: user });
    return errorResult(message);
  };
  try {
    const caller = await personalCaller(options, ctx, (id) => {
      user = id;
    });
    if (!caller) return deny();
    m = messages[caller.language];
    const q = args.question;
    if (typeof q !== "string" || !q.trim() || [...q].length > 1000) return deny();
    if (!(await knowledge(caller.sql as unknown as RepositorySql, caller.user))) return deny(m.unavailable);
    const service = await options.cards.cardServiceProvider?.();
    if (!service) return deny();
    await service.createTeam(q, {
      team: { folder: caller.person.id, user: caller.user, language: caller.language },
      first: { title: m.ask, text: m.share + "\n" + q, options: [m.ask, m.decline] },
    });
    return jsonResult({ message: m.waiting });
  } catch (e) {
    return deny(e instanceof QuestionError ? e.message : undefined);
  }
};

export async function reserveTeam(sql: RepositorySql, b: Binding) {
  if (b.privateId) return;
  const [row] =
    await sql`SELECT 1 FROM cards c JOIN folder_operations op ON op.target_kind='card' AND op.target_id=c.id AND op.operation_type='create_card' AND op.actor_kind='system'
 WHERE op.payload_json->'team'->>'user'=${b.user} AND op.payload_json->'team'->>'privateId' IS NULL
 AND c.status NOT IN ('done','cancelled') AND NOT c.archived OFFSET 4 LIMIT 1`;
  if (row) throw new QuestionError(messages[b.language].limit);
}

async function inspect(
  committed: SqlClient,
  card: CardRow,
  b: Binding,
  deps: TeamDeps | undefined,
  channel: NonNullable<FolderActorParams["auditChannel"]>,
) {
  const id = "team-check:" + card.id;
  // A failed outer card mutation must not refund a check or run it again.
  const status = await committed.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${"team:" + b.user},0))`;
    if ((await tx`SELECT 1 FROM folder_operations WHERE id=${id}`).length) return "repeat";
    const [cap] =
      await tx`SELECT 1 FROM folder_operations WHERE operation_type='team_check' AND payload_json->>'user'=${b.user} AND created_at>=CURRENT_DATE OFFSET 9 LIMIT 1`;
    if (cap) return "limit";
    await tx`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_kind,payload_json)
    VALUES(${id},${card.folder_id},'card',${card.id},'team_check','system',${tx.json({ user: b.user })})`;
    return "new";
  });
  if (status === "limit") return "limit";
  if (status === "repeat") {
    const [old] = await committed<
      { reason: string; editor?: string }[]
    >`SELECT payload_json->>'result' AS reason,payload_json->>'editor' AS editor FROM folder_operations WHERE id=${id} AND payload_json ? 'result'`;
    if (old) return { limited: old.reason === "limited", editor: old.editor ?? undefined };
  }
  const live = deps && status === "new" ? await deps.sql() : undefined;
  let checked =
    live && deps ? await checkTeam(live, deps, deps.issuer, b.user, card.request) : { result: "unavailable" as const };
  let editor: string | undefined;
  if (checked.result === "limited" && live) {
    try {
      const place = await placement(live, null, checked.access.readers, checked.access.writers);
      if (!place.shared) editor = place.folderId;
    } catch (e) {
      // No editor home is an expected fallback. Other placement failures suppress the hint.
      if (!(e instanceof QuestionError)) checked = { result: "unavailable" };
    }
  }
  await committed.begin(async (tx) => {
    await tx`UPDATE folder_operations SET payload_json=${tx.json({ user: b.user, result: checked.result, editor })} WHERE id=${id}`;
    await recordChange(tx, {
      action: "team.check",
      userId: b.user,
      itemKind: "card",
      itemId: card.id,
      channel,
      reason: checked.result,
    });
  });
  return { limited: checked.result === "limited", editor };
}

export async function answerTeam(
  sql: RepositorySql,
  committed: SqlClient,
  card: CardRow,
  actor: FolderActorParams & { questionId: string },
  choice: string | null,
  answer: string,
  service: CardControlPlaneService,
  deps?: TeamDeps,
) {
  if (!card.external_refs?.some((r) => r.kind === "team")) return;
  const [row] = await sql<
    { binding: Binding; request: string }[]
  >`SELECT op.payload_json->'team' AS binding,op.payload_json->>'request' AS request
 FROM folder_operations op JOIN card_questions q ON q.card_id=op.target_id
 JOIN folder_operations a ON a.target_kind='card' AND a.target_id=q.card_id AND a.actor_kind='system' AND a.operation_type='ask_card_question'
 AND a.idempotency_key='ask-preview:'||q.id AND a.payload_json->>'text'=q.text
 WHERE op.target_kind='card' AND op.target_id=${card.id} AND op.operation_type='create_card' AND op.actor_kind='system' AND op.payload_json->'team' IS NOT NULL
 AND q.id=${actor.questionId} AND q.revised_at IS NULL AND q.revision=1 AND q.session_id IS NULL`;
  if (!row) return;
  const b = row.binding,
    m = messages[b.language],
    audit = await boardAuditActor(sql, actor);
  function reject(message = m.changed): never {
    throw new AnswerRefusal(message, {
      ...audit,
      channel: actor.auditChannel ?? "web",
      action: "team.refused",
      itemKind: "card",
      itemId: card.id,
      subjectUserId: audit.userId !== b.user || !isDirectPerson(actor) ? b.user : undefined,
    });
  }
  if (
    !isDirectPerson(actor) ||
    !audit.userId ||
    card.archived ||
    card.status !== "blocked" ||
    card.folder_id !== b.folder ||
    card.request !== row.request
  )
    reject();
  const who = audit.userId!;
  const mode = "mode" in actor ? actor.mode : null;
  if (!b.privateId) {
    if (
      who !== b.user ||
      card.assignee_user_id !== b.user ||
      mode !== "choice" ||
      ![m.ask, m.decline].includes(choice ?? "")
    )
      reject();
    if (choice === m.decline) return "close";
  }
  const target = await knowledge(sql, b.user);
  if (!target) return reject(m.unavailable);
  if (b.privateId && !b.editor) {
    if (b.folder !== target.id || !(await knowledge(sql, who))) reject();
  }
  if (!b.privateId || b.editor) {
    const [home] =
      await sql`SELECT 1 FROM folders WHERE id=${b.folder} AND kind='home' AND home_user_id=${who} AND NOT archived`;
    if (!home) reject();
  }
  const privateId = b.privateId ?? card.id;
  if (!b.privateId || (b.editor && mode === "choice" && choice === m.all)) {
    if (b.privateId && !(await lockPrivateQuestion())) return reject(m.closed);
    const checked = b.privateId
      ? { limited: false, editor: undefined }
      : await inspect(committed, card, b, deps, actor.auditChannel ?? "web");
    if (checked === "limit") return reject(m.daily);
    const editor = checked.editor;
    const request = b.privateId ? row.request : target.name + "\n\n" + row.request;
    const folder = editor ?? target.id;
    try {
      await service.createTeam(request, {
        team: { user: b.user, language: b.language, privateId, folder, editor },
        first: { title: m.title, text: m.reply, options: editor ? [m.no, m.all] : [m.no] },
      });
    } catch {
      return reject(m.retry);
    }
    if (checked.limited) await note(sql, privateId, m.limited);
    return b.privateId ? "close" : "waiting";
  }
  if (mode !== "text" && !(mode === "choice" && choice === m.no)) reject();
  const updated = await lockPrivateQuestion();
  if (!updated) return reject(m.closed);
  await service.deliverTeamAnswer(sql, updated, mode === "choice" ? m.none : answer);
  return { id: updated.id, folder: updated.folder_id };

  async function lockPrivateQuestion() {
    const [original] = await sql<CardRow[]>`SELECT c.* FROM cards c JOIN folders f ON f.id=c.folder_id
   WHERE c.id=${privateId} AND f.kind='home' AND f.home_user_id=${b.user}
   AND c.assignee_user_id=${b.user} AND NOT c.archived AND c.status NOT IN ('done','cancelled') FOR UPDATE OF c`;
    return original;
  }
}
async function note(sql: RepositorySql, id: string, body: string) {
  await sql`INSERT INTO card_comments(id,card_id,author_kind,kind,body) VALUES(${randomUUID()},${id},'agent','note',${body})`;
}
