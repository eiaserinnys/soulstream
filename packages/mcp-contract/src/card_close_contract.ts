import { z } from "zod";

export const cardCloseWhenSchema = z.enum(["review", "machine"]);
export const cardCheckSchema = z.enum(["machine", "eye", "taste"]).describe("확인 등급. machine은 기계 판정, eye는 눈으로 확인, taste는 취향 판단. 생략하면 등급 없음.");
export const cardVerdictSchema = z.object({
  schema: z.literal(1),
  mode: z.enum(["review", "deploy"]),
  exit_code: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  commit: z.string().regex(/^[0-9a-f]{7,40}$/).nullable(),
  spec_sha256_match: z.boolean(),
  ci: z.object({
    state: z.enum(["success", "failure", "pending", "none", "unknown"]),
    url: z.string().url().regex(/^https:\/\//).nullable(),
  }).strict(),
  marks: z.array(z.object({
    kind: z.enum(["new_file", "outside_use", "image", "out_of_scope", "test_weakening"]),
    target: z.string().min(1).max(300),
  }).strict()).max(100),
  marks_truncated: z.boolean().optional(),
  sealed_at: z.string().datetime({ offset: true }),
}).strict().describe("봉인 결과 JSON. 증거 배열과 별도로 판정 전체를 그대로 넣는다.");

export type CardCloseWhen = z.infer<typeof cardCloseWhenSchema>;
export type CardCheck = z.infer<typeof cardCheckSchema>;
export type CardVerdict = z.infer<typeof cardVerdictSchema>;
