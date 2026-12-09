import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import ts from "typescript";

export function collectTypeScriptFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return collectTypeScriptFiles(path);
    return entry.isFile() && entry.name.endsWith(".ts") ? [path] : [];
  });
}

export function parseSourceText(text: string, fileName = "inline.ts"): ts.SourceFile {
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

export function parseSource(path: string): ts.SourceFile {
  return parseSourceText(readFileSync(path, "utf8"), path);
}

export interface SourceViolation {
  line: number;
  kind: string;
  text: string;
}

/** 장벽을 이루는 Task의 두 칸이다. 장벽 모듈만 이 칸을 쓴다. */
export const BARRIER_SLOT_NAMES: ReadonlySet<string> = new Set([
  "interruptRequest",
  "interruptBarrierKind",
]);

function isBarrierSlotName(name: ts.PropertyName | undefined): boolean {
  if (name === undefined) return false;
  return (ts.isIdentifier(name) || ts.isStringLiteral(name)) && BARRIER_SLOT_NAMES.has(name.text);
}

function violation(source: ts.SourceFile, node: ts.Node, kind: string): SourceViolation {
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return { line: line + 1, kind, text: node.getText(source) };
}

function isUndefinedValue(node: ts.Expression): boolean {
  return ts.isIdentifier(node) && node.text === "undefined";
}

/**
 * 장벽 두 칸을 모듈 밖에서 쓸 수 있게 하는 모양을 찾는다.
 * - mutable_form: readonly가 아닌 두 칸 선언(좁은 가변 꼴)
 * - literal_value: 두 칸 값을 채우는 객체 리터럴(펼침 덮어쓰기와 Object.assign 인자 포함)
 * 처음 만들 때 값을 비워 두는 `undefined` 지정만 허용한다.
 */
export function findBarrierSlotViolations(text: string, fileName = "inline.ts"): SourceViolation[] {
  const source = parseSourceText(text, fileName);
  const found: SourceViolation[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isPropertySignature(node) || ts.isPropertyDeclaration(node))
      && isBarrierSlotName(node.name)
      && !node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ReadonlyKeyword)
    ) found.push(violation(source, node, "mutable_form"));
    if (ts.isPropertyAssignment(node) && isBarrierSlotName(node.name) && !isUndefinedValue(node.initializer)) {
      found.push(violation(source, node, "literal_value"));
    }
    if (ts.isShorthandPropertyAssignment(node) && BARRIER_SLOT_NAMES.has(node.name.text)) {
      found.push(violation(source, node, "literal_value"));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** execution_state를 쓰는 SQL(UPDATE, INSERT) 글을 찾는다. 읽기(SELECT)와 표 정의는 지나친다. */
export function findExecutionStateSqlWrites(text: string, fileName = "inline.ts"): SourceViolation[] {
  const source = parseSourceText(text, fileName);
  const found: SourceViolation[] = [];
  const check = (node: ts.Node, sql: string): void => {
    if (/\bexecution_state\b/.test(sql) && /\b(UPDATE|INSERT)\b/i.test(sql)) {
      found.push(violation(source, node, "execution_state_write"));
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      check(node, node.text);
      return;
    }
    if (ts.isTemplateExpression(node)) {
      check(node, node.head.text + node.templateSpans.map((span) => span.literal.text).join(" "));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}
