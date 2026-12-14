import { useState } from "react";
import { Button, Checkbox, Input } from "@seosoyoung/soul-ui";

type Named = { id: string; name: string };
type Entry = { folderId: string | null; level: string };
export interface Catalog {
  roles: (Named & { entries: Entry[] })[];
  groups: (Named & { memberIds: string[] })[];
  assignments: { principalKind: string; principalId: string; roleId: string }[];
}
export async function saveAssignments(
  request: typeof fetch,
  principalKind: "user" | "group",
  principalId: string,
  roleIds: string[],
) {
  const res = await request("/api/admin/role-assignments", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ principalId, principalKind, roleIds }),
  });
  if (!res.ok)
    throw new Error((await res.json()).detail ?? "Could not save roles");
}

const selectStyle =
  "h-9 rounded-floor border border-border bg-background px-2 text-sm";
export function RolesAndGroups({
  catalog,
  folders,
  users,
  request,
  reload,
}: {
  catalog: Catalog;
  folders: Named[];
  users: { email: string; id: string }[];
  request: typeof fetch;
  reload: () => Promise<void>;
}) {
  const [group, setGroup] = useState(false);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [members, setMembers] = useState<string[]>([]);
  const [roles, setRoles] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function select(isGroup: boolean, key: string) {
    const item = (isGroup ? catalog.groups : catalog.roles).find(
      (r) => r.id === key,
    );
    setGroup(isGroup);
    setId(key);
    setName(item?.name ?? "");
    setError("");
    setEntries(item && "entries" in item ? item.entries : []);
    setMembers(item && "memberIds" in item ? item.memberIds : []);
    setRoles(
      catalog.assignments
        .filter((a) => a.principalKind === "group" && a.principalId === key)
        .map((a) => a.roleId),
    );
  }
  async function save() {
    setBusy(true);
    setError("");
    try {
      const result = await request(
        group ? "/api/admin/groups" : "/api/admin/roles",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: id || undefined,
            name,
            ...(group ? { memberIds: members } : { entries }),
          }),
        },
      );
      const data = await result.json();
      if (!result.ok) throw new Error(data.detail ?? "Could not save changes");
      setId(data.id);
      if (group) await saveAssignments(request, "group", data.id, roles);
      await reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function choices(
    title: string,
    items: Named[],
    selected: string[],
    change: (next: string[]) => void,
  ) {
    return (
      <fieldset className="space-y-2">
        <legend className="font-medium">{title}</legend>
        {items.map((item) => (
          <label className="flex items-center gap-2" key={item.id}>
            <Checkbox
              checked={selected.includes(item.id)}
              onCheckedChange={(checked) =>
                change(
                  checked
                    ? [...selected, item.id]
                    : selected.filter((key) => key !== item.id),
                )
              }
            />
            {item.name}
          </label>
        ))}
      </fieldset>
    );
  }
  return (
    <section className="space-y-4 rounded-floor border border-border p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto font-semibold">Roles &amp; Groups</h3>
        {[false, true].map((g) => (
          <Button
            key={String(g)}
            size="sm"
            disabled={busy}
            variant={g === group ? "default" : "outline"}
            onClick={() => select(g, "")}
          >
            {g ? "Groups" : "Roles"}
          </Button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <select
          className={selectStyle}
          aria-label="Edit or create"
          value={id}
          disabled={busy}
          onChange={(e) => select(group, e.target.value)}
        >
          <option value="">New {group ? "group" : "role"}</option>
          {(group ? catalog.groups : catalog.roles).map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <Input
          placeholder={group ? "Group name" : "Role name"}
          aria-label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      {group ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {choices(
            "Members",
            users.map((u) => ({ id: u.id, name: u.email })),
            members,
            setMembers,
          )}
          {choices("Assigned roles", catalog.roles, roles, setRoles)}
        </div>
      ) : (
        <>
          <p className="text-muted-foreground">
            Inherit uses the nearest parent entry. Other roles can grant more
            access.
          </p>
          <div className="max-h-64 divide-y divide-border overflow-auto">
            {[
              { id: null, name: "All folders and folderless sessions" },
              ...folders,
            ].map((f) => (
              <label
                className="flex items-center justify-between gap-2 py-2"
                key={f.id ?? "root"}
              >
                <span className="truncate">{f.name}</span>
                <select
                  className={selectStyle}
                  value={entries.find((e) => e.folderId === f.id)?.level ?? ""}
                  onChange={(event) => {
                    const level = event.target.value;
                    setEntries((prev) => [
                      ...prev.filter((e) => e.folderId !== f.id),
                      ...(level ? [{ folderId: f.id, level }] : []),
                    ]);
                  }}
                >
                  <option value="">{f.id ? "Inherit" : "No entry"}</option>
                  {["none", "view", "use", "edit", "manage"].map((level) => (
                    <option key={level}>{level}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </>
      )}
      {error && (
        <div role="alert" className="text-destructive-foreground">
          {error}
        </div>
      )}
      <Button
        size="sm"
        disabled={busy || !name.trim()}
        onClick={() => void save()}
      >
        Save {group ? "group" : "role"}
      </Button>
    </section>
  );
}
