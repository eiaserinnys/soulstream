import { listDefinitionTriggers, roles as bindingRoles, ruleDefinitionSchema, type Predicate } from "./types.js";
export { events, facts, actions } from "./types.js";
export { bindingRoles };
export const roles = ["triage", "advisor"] as const;
export const triggers = ["event", "threshold", "interval", "node_resource"] as const;
export const presets = ["three-failures@1", "librarian@1"] as const;
export const phase2Presets = ["require-review-pass@1", "publish-gate@1", "spawn-publish-card@1"] as const;
export const nodeResourcePresets = [
  "node-resource-cpu-alert@1",
  "node-resource-memory-alert@1",
  "node-resource-disk-alert@1",
  "node-resource-recovered@1",
  "node-resource-low-load@1",
] as const;
export const allPresets = [...presets, ...phase2Presets, ...nodeResourcePresets] as const;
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
  )
  .refine(
    (def) => {
      const action = def.then[0];
      return def.plane === "guard"
        ? def.trigger.type === "event" && action.type === "deny"
        : action.type !== "deny";
    },
    { path: ["plane"], message: "Guard 규칙은 이벤트 트리거와 deny 액션만, Automation 규칙은 deny 액션을 쓸 수 없습니다." },
  );
export function validateRuleDefinition(def: unknown) {
  return validated.safeParse(def);
}
