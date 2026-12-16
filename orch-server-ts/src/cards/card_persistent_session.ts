import { asRecord } from "@soulstream/wire-schema/json-record";

export const PERSISTENT_CREATE_CARD_MESSAGE = "퍼시스턴트 세션은 카드를 만들 때 담당(assignee)과 모델 프리셋을 모두 적어야 합니다.";
export const PERSISTENT_START_WORK_MESSAGE = "퍼시스턴트 세션은 start_card_work를 부를 수 없습니다.";

export function isPersistentSessionMetadata(metadata: unknown): boolean {
  if (!Array.isArray(metadata)) return false;
  for (let index = metadata.length - 1; index >= 0; index--) {
    const entry = asRecord(metadata[index]);
    if (entry?.type !== "persistent_session") continue;
    return asRecord(entry.value)?.enabled === true;
  }
  return false;
}
