// 구성 보기(AgentContextAssemblyView)의 스킬 계산. 미리보기 응답과 줄 계산은 wire-schema agent_profile_context에 있다.
import type { Row } from "../../../packages/wire-schema/src/agent_profile_context";
import { loadedHow, skillForCard, type LoadedHow, type SkillGuide } from "../../../packages/wire-schema/src/skill_guides";

export interface ListedSkill { skill: SkillGuide; rowKey: string; how: LoadedHow }

/** 상시 목록의 스킬: 실린 문서 가운데 스킬 엔트리 카드인 것. 주입 순서대로, 이름마다 한 번만. */
export function collectListedSkills(rows: readonly Row[], skillsByCard: ReadonlyMap<string, SkillGuide>): ListedSkill[] {
  const seen = new Map<string, ListedSkill>();
  for (const row of rows) {
    const documents = row.documents ?? [];
    const nodeIds = new Set(documents.map(document => document.node_id));
    for (const document of documents) {
      const skill = skillForCard(skillsByCard, document.card_id);
      const how = skill ? loadedHow(row.context, document, skillsByCard, nodeIds) : null;
      if (skill && how && !seen.has(skill.name)) seen.set(skill.name, { skill, rowKey: row.key, how });
    }
  }
  return Array.from(seen.values());
}

/** 한 소스에 실린 스킬의 정의 원문 후보(본문 노드). */
export function skillChoices(row: Row, skillsByCard: ReadonlyMap<string, SkillGuide>): Array<{ name: string; nodeId: string }> {
  return (row.documents ?? []).flatMap((document) => {
    const skill = skillForCard(skillsByCard, document.card_id);
    return skill ? [{ name: skill.name, nodeId: skill.body_node_id }] : [];
  });
}
