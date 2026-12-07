export function retainEqualValue<T>(previous: T | undefined, next: T): T {
  return share(previous, next) as T;
}

function share(previous: unknown, next: unknown): unknown {
  if (Object.is(previous, next)) return previous;
  if (Array.isArray(previous) && Array.isArray(next)) return shareArray(previous, next);
  if (isPlainObject(previous) && isPlainObject(next)) return shareObject(previous, next);
  return next;
}

function shareArray(previous: readonly unknown[], next: readonly unknown[]): readonly unknown[] {
  let equal = previous.length === next.length;
  const result = next.map((item, index) => {
    const shared = share(previous[index], item);
    if (!Object.is(shared, previous[index])) equal = false;
    return shared;
  });
  return equal ? previous : result;
}

function shareObject(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const keys = Object.keys(next);
  let equal = Object.keys(previous).length === keys.length;
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const shared = share(previous[key], next[key]);
    if (!Object.prototype.hasOwnProperty.call(previous, key) || !Object.is(shared, previous[key])) {
      equal = false;
    }
    result[key] = shared;
  }
  return equal ? previous : result;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
