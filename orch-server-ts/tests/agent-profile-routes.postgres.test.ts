import { expect, it } from "vitest";

it("lets Admins create and move categories and refuses deletion while occupied", async () => {
  const { agentRolesTestApp } = await import("./helpers/agent_roles_test_app.js");
  const { app, sql, close, denyAdmin } = await agentRolesTestApp();
  const change = (payload: object) => app.inject({ method: "POST", url: "/api/admin/agent-categories", payload });
  try {
    const parent = await change({ action: "save", name: "Parent", parentId: null });
    const child = await change({ action: "save", name: "Child", parentId: null });
    expect(parent.statusCode, parent.body).toBe(200);
    expect(child.statusCode, child.body).toBe(200);
    const parentId = parent.json().id;
    const id = child.json().id;
    expect((await change({ action: "save", id, name: "Renamed", parentId })).statusCode).toBe(200);
    expect((await change({ action: "delete", id: parentId })).statusCode).toBe(409);
    const placed = await app.inject({ method: "POST", url: "/api/admin/agent-profile-category",
      payload: { agentId: "test-agent", categoryId: id } });
    expect(placed.statusCode, placed.body).toBe(200);
    expect(await sql`SELECT category_id FROM agent_profiles WHERE agent_id='test-agent'`).toEqual([{ category_id: id }]);
    expect((await change({ action: "delete", id })).statusCode).toBe(409);
    denyAdmin();
    expect((await change({ action: "save", name: "Forbidden", parentId: null })).statusCode).toBe(403);
  } finally {
    await close();
  }
});
