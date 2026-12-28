import { errorResult, jsonResult } from "@soulstream/mcp-contract";
import { cardAccess } from "./card_access.js";
import { listSuggestions, openSuggestions } from "./suggestions.js";
import type { McpToolHandler } from "../mcp/types.js";
import { checkLibrarian } from "./eligibility.js";
import { openQuestions, placement, QuestionError, replies } from "./questions.js";

export const librarian: McpToolHandler = async (options, args, context) => {
  const deadline = Date.now() + 27000;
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
        ? errorResult(
            args.action === "ask"
              ? "Atom unavailable. No card was created."
              : args.action === "settle"
                ? "Atom unavailable. The card was not settled."
                : "Atom unavailable. Questions and suggestions could not be listed.",
          )
        : denied();
    const service = await options.cards.cardServiceProvider?.();
    if (!service) return errorResult("Card service unavailable.");
    if (args.action === "settle") {
      if (typeof args.card_id !== "string" || typeof args.note !== "string")
        return errorResult("Supply card_id and note.");
      const [pending] = await openSuggestions(sql, args.card_id);
      if (pending) {
        if (args.outcome !== "merged" && args.outcome !== "refused") return errorResult("Choose merged or refused.");
        if (pending.atom_card_id && !(await checked.readCard(pending.atom_card_id, deadline)))
          return errorResult("Cannot verify Atom access. The suggestion remains open.");
        await service.settleLibrarianQuestion(args.card_id, args.note, { outcome: args.outcome, session });
        return jsonResult({ settled: true });
      }
      await service.settleLibrarianQuestion(args.card_id, args.note);
      return jsonResult({ settled: true });
    }
    const config = await deps.config?.();
    const url = config?.atom_server_url.trim().replace(/\/+$/, "");
    if (!config?.atom_enabled || !url || !deps.issuer) return denied();
    const access = (ids: string[]) => cardAccess(sql, url, deps.issuer, ids);
    if (args.action === "list") {
      const open = await openQuestions(sql);
      const responses = await replies(
        sql,
        open.map((row) => row.id),
      );
      const questions = await Promise.all(
        open.map(async (row) => {
          // A deleted source or failed lookup must not remove a case from the
          // exclusion list. Without verified writers, withhold just its replies.
          const rights = row.knowledge ? null : await access(row.ids);
          const visible =
            typeof rights === "string"
              ? []
              : responses.filter((r) => r.card_id === row.id && (!rights || rights.writers.has(r.person)));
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
      return jsonResult({
        ...(await listSuggestions(sql, checked.readCard, deadline)),
        questions,
        exclude_card_ids: open.flatMap((row) => row.ids),
      });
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
    if (typeof args.suggestion_id === "string") {
      const [pending] = await openSuggestions(sql, args.suggestion_id);
      if (!pending || (pending.atom_card_id && !(await checked.readCard(pending.atom_card_id, deadline))))
        return errorResult("Suggestion unavailable. No question was created.");
      if (pending.atom_card_id && !ids.includes(pending.atom_card_id))
        return errorResult("Include the suggestion source in card_ids.");
    }
    const rights = await access(ids);
    if (typeof rights === "string") return errorResult(rights + " No card was created.");
    const target = await placement(sql, session, rights.readers, rights.writers);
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
