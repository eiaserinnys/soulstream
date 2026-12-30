import { ruleDefinitionSchema, type Predicate } from "./types.js";
export { events, facts, actions, roles } from "./types.js";
export const presets = ["three-failures@1"] as const;
const validated = ruleDefinitionSchema.refine(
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
);
export function validateRuleDefinition(def: unknown) {
  return validated.safeParse(def);
}
