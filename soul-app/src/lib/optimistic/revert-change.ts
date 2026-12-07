import { isRecord } from '../../../../packages/wire-schema/src/json_record';

export function revertChange<T>(before: T, after: T, current: T): T {
  if (Object.is(before, after)) return current;
  if (Object.is(after, current)) return before;
  if (Array.isArray(before) && Array.isArray(after) && Array.isArray(current)) {
    return revertList(before, after, current) as T;
  }
  if (!isRecord(before) || !isRecord(after) || !isRecord(current)) return current;
  const result: Record<string, unknown> = { ...current };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const value = revertChange(before[key], after[key], current[key]);
    if (value === undefined && !(key in before)) delete result[key];
    else result[key] = value;
  }
  return result as T;
}

function revertList(before: unknown[], after: unknown[], current: unknown[]): unknown[] {
  const beforeById = new Map(before.map((item) => [identityOf(item), item]));
  const afterById = new Map(after.map((item) => [identityOf(item), item]));
  if (beforeById.has(undefined) || afterById.has(undefined)) return current;
  const result = current
    .filter((item) => !afterById.has(identityOf(item)) || beforeById.has(identityOf(item)))
    .map((item) => {
      const id = identityOf(item);
      return beforeById.has(id) && afterById.has(id)
        ? revertChange(beforeById.get(id), afterById.get(id), item)
        : item;
    });
  before.forEach((item, index) => {
    const id = identityOf(item);
    if (!afterById.has(id) && !result.some((existing) => identityOf(existing) === id)) {
      result.splice(index, 0, item);
    }
  });
  return result;
}

function identityOf(item: unknown): unknown {
  if (!isRecord(item)) return item;
  return item.id ?? item.agentSessionId ?? (isRecord(item.page) ? item.page.id : undefined);
}
