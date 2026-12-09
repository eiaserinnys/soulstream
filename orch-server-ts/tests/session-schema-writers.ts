export interface SessionWriterRegistration {
  name: string;
  writesStatus: boolean;
  dynamicWrite?: boolean;
}

interface SchemaSessionWriter {
  name: string;
  writesStatus: boolean;
  dynamicWrite: boolean;
}

const FUNCTION_START = /CREATE OR REPLACE FUNCTION\s+(\w+)\s*\(/g;

/** schema 글에서 sessions를 INSERT하거나 UPDATE하는 함수를 모두 뽑는다. */
export function scanSchemaSessionWriters(schema: string): SchemaSessionWriter[] {
  const writers: SchemaSessionWriter[] = [];
  for (const match of schema.matchAll(FUNCTION_START)) {
    const start = match.index!;
    const body = schema.slice(start, schema.indexOf("$$;", start) + 3);
    const inserts = /\bINSERT\s+INTO\s+sessions\b/.test(body);
    const updates = /\bUPDATE\s+sessions\b/.test(body);
    if (!inserts && !updates) continue;
    const dynamicWrite = /\bEXECUTE\b/.test(body);
    writers.push({
      name: match[1]!,
      dynamicWrite,
      writesStatus: (inserts && /\bstatus\b/.test(body))
        || /\bstatus\s*=/.test(body)
        || (dynamicWrite && /'status'/.test(body)),
    });
  }
  return writers;
}

/** schema의 sessions 쓰기 함수와 등록 목록이 어긋난 곳을 글로 돌려준다. 비어 있으면 일치한다. */
export function findSessionWriterProblems(
  schema: string,
  registered: readonly SessionWriterRegistration[],
): string[] {
  const actual = new Map(scanSchemaSessionWriters(schema).map((writer) => [writer.name, writer]));
  const listed = new Map(registered.map((writer) => [writer.name, writer]));
  const problems: string[] = [];
  for (const [name, writer] of actual) {
    const entry = listed.get(name);
    if (!entry) {
      problems.push(`${name}: sessions를 쓰는 함수가 SESSION_SQL_WRITERS에 없다`);
      continue;
    }
    if (entry.writesStatus !== writer.writesStatus) {
      problems.push(`${name}: writesStatus가 ${entry.writesStatus}인데 본문은 상태를 ${writer.writesStatus ? "쓴다" : "쓰지 않는다"}`);
    }
    if ((entry.dynamicWrite ?? false) !== writer.dynamicWrite) {
      problems.push(`${name}: dynamicWrite가 ${entry.dynamicWrite ?? false}인데 본문은 EXECUTE로 sessions를 ${writer.dynamicWrite ? "쓴다" : "쓰지 않는다"}`);
    }
  }
  for (const name of listed.keys()) {
    if (!actual.has(name)) problems.push(`${name}: SESSION_SQL_WRITERS에 있으나 schema에 sessions를 쓰는 함수가 없다`);
  }
  return problems;
}
