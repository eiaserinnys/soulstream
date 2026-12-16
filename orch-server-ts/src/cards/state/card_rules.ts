import { CARD_STATUSES } from "@soulstream/wire-schema";
import { z } from "zod";

const preset = {
  id: "independent-review",
  version: 1,
  rules: [
    {
      id: "open-review-card",
      trigger: {
        event: "status_entered",
        to: ["supervisor_review"],
      },
      when: [{ fact: "card.linkedAs", eq: null }],
      effect: {
        type: "create_linked_card",
        linkType: "review",
        card: {
          title: "Review: {{card.title}}",
          request:
            'Role: reviewer\nReview card #{{card.number}}. Close this card as done with outcome "pass" or "fail".',
          assignee: {
            agentId: "reviewer",
            backend: { differentFrom: "card.assignee" },
          },
          queue: true,
        },
        returnLink: {
          onStatus: ["done", "cancelled"],
        },
      },
    },
    {
      id: "freeze-during-review",
      trigger: {
        event: "transition_attempted",
        from: ["supervisor_review"],
      },
      when: [
        { fact: "actor.kind", in: ["agent", "llm"] },
        { fact: "card.linkedAs", eq: null },
        {
          fact: "linked.review.status",
          in: [
            "todo",
            "queued",
            "running",
            "blocked",
            "awaiting_verification",
            "supervisor_review",
            "review",
            "on_hold",
          ],
        },
      ],
      effect: {
        type: "deny",
        guidance: "Wait for the linked review card to finish or be cancelled.",
      },
    },
    {
      id: "require-pass",
      trigger: {
        event: "transition_attempted",
        to: ["review", "done"],
      },
      when: [
        { fact: "actor.kind", in: ["agent", "llm"] },
        { fact: "card.linkedAs", eq: null },
        { fact: "linked.review.outcome", ne: "pass" },
      ],
      effect: {
        type: "deny",
        guidance:
          "An independent passing review is required before moving to review or done. Request an independent review first.",
      },
    },
    {
      id: "independent-verdict",
      trigger: {
        event: "transition_attempted",
        to: ["done"],
      },
      when: [
        { fact: "actor.kind", in: ["agent", "llm"] },
        { fact: "card.linkedAs", eq: "review" },
        { fact: "actor.independentOfSource", eq: false },
      ],
      effect: {
        type: "deny",
        guidance:
          "This review card must be completed by a different session and backend than the work card's assignee.",
      },
    },
  ],
} as const;

export const statuses = CARD_STATUSES;
const targets = z.array(z.enum(statuses)).min(1);
const id = z.string().regex(/\S/);
const fact = z
  .string()
  .regex(/^(actor\.(kind|independentOfSource)|card\.linkedAs|linked\.[^.]+\.(status|outcome))$/);
const scalar = z.union([z.string(), z.boolean(), z.null()]);
const when = z.array(
  z
    .union([
      z.strictObject({ fact, eq: scalar }),
      z.strictObject({ fact, ne: scalar }),
      z.strictObject({ fact, in: z.array(scalar) }),
    ])
    .refine((condition) => {
      if (!condition.fact.endsWith(".status")) return true;
      const values = "in" in condition ? condition.in : ["eq" in condition ? condition.eq : condition.ne];
      return values.every((value) => value === null || statuses.some((status) => status === value));
    }, "Unknown linked status"),
);
const deny = z.strictObject({
  id,
  when,
  trigger: z.strictObject({
    event: z.literal("transition_attempted"),
    from: targets.optional(),
    to: targets.optional(),
  }),
  effect: z.strictObject({ type: z.literal("deny"), guidance: id }),
});
const create = z.strictObject({
  id,
  when,
  trigger: z.strictObject({ event: z.literal("status_entered"), to: targets }),
  effect: z.strictObject({
    type: z.literal("create_linked_card"),
    linkType: id.regex(/^[^.]+$/),
    card: z.strictObject({
      title: id,
      request: id,
      queue: z.boolean(),
      assignee: z
        .strictObject({
          agentId: id,
          backend: z.strictObject({ differentFrom: z.literal("card.assignee") }),
        })
        .optional(),
    }),
    returnLink: z.strictObject({
      onStatus: z.array(z.enum(["review", "done", "cancelled", "blocked"])).min(1),
      onOutcome: id.max(24).optional(),
    }),
  }),
});
const rules = z.array(z.union([deny, create]));
export type Rule = z.infer<typeof rules>[number];
const builtin = rules.parse(preset.rules);
const common = { version: z.literal(1), disabled: z.array(id).optional() };
export const cardRulesSchema = z
  .union([
    z.strictObject({ ...common, ruleSet: z.literal("independent-review@1"), reviewerAgentId: id.optional() }),
    z.strictObject({ ...common, rules }),
  ])
  .refine((policy) => {
    const all = "rules" in policy ? policy.rules : builtin;
    const ids = new Set(all.map((rule) => rule.id));
    return ids.size === all.length && !policy.disabled?.some((key) => !ids.has(key));
  }, "Duplicate rule id or unknown disabled rule");
export function resolveRules(input: unknown): Rule[] {
  if (input === undefined) return [];
  const policy = cardRulesSchema.parse(input);
  const selected = "rules" in policy ? policy.rules : structuredClone(builtin);
  if ("reviewerAgentId" in policy && policy.reviewerAgentId) {
    for (const { effect } of selected) {
      if (effect.type === "create_linked_card" && effect.card.assignee) {
        effect.card.assignee.agentId = policy.reviewerAgentId;
      }
    }
  }
  return selected.filter(
    (rule) => !policy.disabled?.includes(rule.id),
  );
}

export type Policy = { rules: Rule[]; facts: Record<string, unknown> };
export function matches(rule: Rule, from: string, to: string, facts: Policy["facts"]) {
  if (rule.effect.type === "deny" && facts["actor.kind"] === "user") return false;
  const trigger = rule.trigger;
  if (trigger.to && !trigger.to.some((status) => status === to)) return false;
  if ("from" in trigger && trigger.from && !trigger.from.some((status) => status === from)) return false;
  return rule.when.every((condition) => {
    const value = facts[condition.fact] ?? null;
    if ("eq" in condition) return value === condition.eq;
    if ("ne" in condition) return value !== condition.ne;
    return condition.in.some((v) => v === value);
  });
}
