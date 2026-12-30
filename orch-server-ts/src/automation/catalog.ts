import { listDefinitionTriggers, ruleDefinitionSchema, type Predicate } from "./types.js";
export { events, facts, actions, roles } from "./types.js";
export const presets = ["three-failures@1", "librarian@1"] as const;
const validated = ruleDefinitionSchema
  .refine(
    ({ when }) => {
      let count = 0;
      function withinLimits(node: Predicate, depth: number): boolean {
        if (++count > 20 || depth > 3) return false;
        if ("fact" in node) return true;
        if ("not" in node) return withinLimits(node.not, depth + 1);
        return ("and" in node ? node.and : node.or).every((child) => withinLimits(child, depth + 1));
      }
      return withinLimits(when, 1);
    },
    { path: ["when"], message: "조건은 깊이 3, 노드 20개까지 허용합니다." },
  )
  .refine(
    (def) =>
      listDefinitionTriggers(def).every(
        (trigger) =>
          trigger.type !== "interval" ||
          trigger.everyDays !== undefined ||
          trigger.everySeconds !== undefined,
      ),
    { path: ["trigger"], message: "interval 트리거는 everyDays 또는 everySeconds가 필요합니다." },
  )
  .refine(
    (def) => {
      const ids = listDefinitionTriggers(def).map((trigger) => trigger.id);
      return new Set(ids).size === ids.length;
    },
    { path: ["trigger"], message: "트리거 id는 중복될 수 없습니다." },
  );
export function validateRuleDefinition(def: unknown) {
  return validated.safeParse(def);
}
