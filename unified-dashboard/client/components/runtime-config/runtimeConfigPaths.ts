import { isRecord } from "../../../../packages/wire-schema/src/json_record";

export function getPath(source: unknown, path: string): unknown {
  let current: unknown = source;
  for (const segment of path.split(".")) {
    if (!isRecord(current) || !(segment in current)) return undefined;
    current = current[segment];
  }
  return current;
}

export function hasPath(source: unknown, path: string): boolean {
  let current: unknown = source;
  for (const segment of path.split(".")) {
    if (!isRecord(current) || !(segment in current)) return false;
    current = current[segment];
  }
  return true;
}

export function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const segments = path.split(".");
  let current = target;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index]!;
    if (!isRecord(current[segment])) current[segment] = {};
    current = current[segment] as Record<string, unknown>;
  }
  current[segments.at(-1)!] = value;
}

export function deletePath(target: Record<string, unknown>, path: string): void {
  const segments = path.split(".");
  let current: unknown = target;
  for (let index = 0; index < segments.length - 1; index += 1) {
    if (!isRecord(current)) return;
    current = current[segments[index]!];
  }
  if (isRecord(current)) delete current[segments.at(-1)!];
}
