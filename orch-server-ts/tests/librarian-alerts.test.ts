import { expect, it, vi } from "vitest";
import { checkAlerts, defaults, type Alerts } from "../src/librarian/alerts.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

function checkWith(createCard: Awaited<ReturnType<Alerts["serviceProvider"]>>["createCard"]) {
  const sql = vi.fn(async (query: TemplateStringsArray) => {
    const statement = query.join("");
    if (statement.includes("FROM folders")) return [{ id: "knowledge" }];
    if (statement.includes("FROM folder_operations")) return [];
    if (statement.includes("FROM audit_entries")) return [{ total: 20, misses: 6 }];
    throw new Error("Unexpected alert query");
  });
  return checkAlerts(sql as unknown as LivePostgresSql, {
    language: "en", serviceProvider: async () => ({ createCard }),
  }, defaults);
}

type CreateCard = Awaited<ReturnType<Alerts["serviceProvider"]>>["createCard"];
const weeklyKey = "team-alert:7:first";
const monthlyKey = "team-alert:30:first";

it.each([
  { code: "23505", constraint_name: "uq_folder_ops_idem" },
  { code: "FOLDER_IDEMPOTENCY_CONFLICT", statusCode: 409 },
])("accepts a concurrent alert creation with code $code", async conflict => {
  const createCard = vi.fn<CreateCard>().mockRejectedValue(Object.assign(new Error("Concurrent create"), conflict));
  await expect(checkWith(createCard)).resolves.toBeUndefined();
  expect(createCard.mock.calls.map(([input]) => input.idempotencyKey)).toEqual([weeklyKey, monthlyKey]);
});

it.each([weeklyKey, monthlyKey])("checks both periods when %s fails", async failingKey => {
  const failure = Object.assign(new Error("Unexpected unique violation"), {
    code: "23505", constraint_name: "another_constraint",
  });
  const createCard = vi.fn<CreateCard>(async input => {
    if (input.idempotencyKey === failingKey) throw failure;
    return {} as Awaited<ReturnType<CreateCard>>;
  });
  await expect(checkWith(createCard)).rejects.toBe(failure);
  expect(createCard.mock.calls.map(([input]) => input.idempotencyKey)).toEqual([weeklyKey, monthlyKey]);
});
