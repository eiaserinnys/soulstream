import { errorResult, jsonResult } from "@soulstream/mcp-contract";
import { createAtomAdminClient } from "../atom/atom_admin_client.js";
import { createAtomConnectionRepository } from "../atom/atom_connection_repository.js";
import type { McpToolHandler } from "../mcp/types.js";
import { checkLibrarian } from "./eligibility.js";
import { openQuestions, placement, QuestionError, replies } from "./questions.js";

export const librarian: McpToolHandler = async (options, args, context) => {
  const session = context.callerSessionId;
  const deps = options.librarian;
  const denied = () => errorResult("Only the configured, eligible Librarian can use this tool.");
  if (
    !deps ||
    !session ||
    context.principal !== "internal" ||
    context.systemCaller ||
    context.ownedAgent ||
    context.externalCaller ||
    context.oauthPerson
  )
    return denied();
  try {
    const sql = await deps.sql();
    const [selected] = await sql`SELECT 1 FROM system_settings WHERE setting_key='librarian'
      AND value->>'session_id'=${session}`;
    if (!selected) return denied();
    const checked = await checkLibrarian(sql, deps, session, false);
    if (typeof checked === "string")
      return checked === "atom_unavailable" || checked === "atom_disconnected"
        ? errorResult("Atom unavailable. No card was created.")
        : denied();
    const service = await options.cards.cardServiceProvider?.();
    if (!service) return errorResult("Card service unavailable.");
    if (args.action === "settle") {
      if (typeof args.card_id !== "string" || typeof args.note !== "string")
        return errorResult("Supply card_id and note.");
      await service.settleLibrarianQuestion(args.card_id, args.note);
      return jsonResult({ settled: true });
    }
    const config = await deps.config?.();
    const url = config?.atom_server_url.trim().replace(/\/+$/, "");
    if (!config?.atom_enabled || !url || !deps.issuer) return denied();
    const client = createAtomAdminClient(url, () => createAtomConnectionRepository(sql).readKey(url));
    const access = async (ids: string[]) => {
      const data = await client.cardAccess(ids).catch(() => {
        throw new QuestionError("Atom unavailable. No card was created.");
      });
      if (data.cards.length !== ids.length || data.cards.some((card, i) => !card.found || card.card_id !== ids[i]))
        throw new QuestionError("Unknown Atom card. No card was created.");
      const subjects = (people: typeof data.readers) =>
        new Set(people.flatMap((p) => p.identities.filter((i) => i.issuer === deps.issuer).map((i) => i.subject)));
      return { readers: subjects(data.readers), writers: subjects(data.writers) };
    };
    if (args.action === "list") {
      const open = await openQuestions(sql);
      const responses = await replies(
        sql,
        open.map((row) => row.id),
      );
      const questions = await Promise.all(
        open.map(async (row) => {
          const writers = row.knowledge ? null : (await access(row.ids)).writers;
          const visible = responses.filter((r) => r.card_id === row.id && (!writers || writers.has(r.person)));
          const answer = visible.find((r) => r.answer !== null);
          return {
            card_id: row.id,
            number: row.number,
            card_ids: row.ids,
            answer: answer?.answer ?? null,
            selected_option: answer?.selected_option ?? null,
            comments: visible.flatMap((r) => (r.body === null ? [] : [r.body])),
          };
        }),
      );
      return jsonResult({ questions, exclude_card_ids: open.flatMap((row) => row.ids) });
    }
    if (
      args.action !== "ask" ||
      !Array.isArray(args.card_ids) ||
      !Array.isArray(args.options) ||
      typeof args.title !== "string" ||
      typeof args.text !== "string"
    )
      return errorResult("Supply card_ids, title, text and options.");
    const ids = [...new Set<string>(args.card_ids)];
    const { readers, writers } = await access(ids);
    const target = await placement(sql, session, readers, writers);
    const title = target.shared ? args.title : "Please review a knowledge question.";
    const result = await service.createLibrarianQuestion(target.folderId, {
      ids,
      first: { title, text: args.text, options: args.options },
    });
    return jsonResult({ card_id: result.operation.target_id });
  } catch (error) {
    return errorResult(error instanceof QuestionError ? error.message : "Librarian operation failed.");
  }
};
