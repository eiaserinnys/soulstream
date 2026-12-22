import { useTranslation } from "react-i18next";
import { CatalogSelectionField } from "./CatalogSelectionField";
import { useRef, useState } from "react";
import { Button, Checkbox, Input } from "@seosoyoung/soul-ui";

import { checkContradictionResponse, ContradictionDialog, ContradictionWarning } from "./ContradictionsTab";

type Named = { id: string; name: string };
type Entry =
  | { folderId: string | null; effect?: "allow"; level: string }
  | { folderId: string; effect: "deny" };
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
  fallback: string,
  confirmContradictions = false,
) {
  const res = await request("/api/admin/role-assignments", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ principalId, principalKind, roleIds, confirmContradictions }),
  });
  if (!res.ok) {
    checkContradictionResponse(res.status, await res.json().catch(() => null));
    throw new Error(fallback);
  }
}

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
  const { t } = useTranslation();
  const [group, setGroup] = useState(false);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [members, setMembers] = useState<string[]>([]);
  const [roles, setRoles] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const saveButton = useRef<HTMLButtonElement>(null);
  const [warning, setWarning] = useState<ContradictionWarning | null>(null);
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
  async function save(confirmContradictions = false) {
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
            ...(group ? { memberIds: members, roleIds: roles } : { entries }),
            confirmContradictions,
          }),
        },
      );
      const data = await result.json();
      checkContradictionResponse(result.status, data);
      if (!result.ok) throw new Error(t("admin.users.saveChangesError"));
      setId(data.id);
      setWarning(null);
      await reload();
    } catch (e) {
      if (e instanceof ContradictionWarning) setWarning(e);
      else {
        setWarning(null);
        setError(t("admin.users.saveChangesError"));
      }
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
        <h3 className="mr-auto font-semibold">{t("admin.users.titleRoles")}</h3>
        {[false, true].map((g) => (
          <Button
            key={String(g)}
            size="sm"
            disabled={busy}
            variant={g === group ? "default" : "outline"}
            onClick={() => select(g, "")}
          >
            {t(g ? "admin.users.groups" : "admin.users.roles")}
          </Button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <CatalogSelectionField
          labelClassName="sr-only"
          label={t("admin.users.choose")}
          ariaLabel={t("admin.users.choose")}
          value={id}
          disabled={busy}
          selectedLabel={
            (group ? catalog.groups : catalog.roles).find((r) => r.id === id)
              ?.name ??
            t(group ? "admin.users.newGroup" : "admin.users.newRole")
          }
          options={[
            {
              value: "",
              label: t(group ? "admin.users.newGroup" : "admin.users.newRole"),
            },
            ...(group ? catalog.groups : catalog.roles).map((r) => ({
              value: r.id,
              label: r.name,
            })),
          ]}
          onValueChange={(key) => select(group, key)}
        />
        <Input
          placeholder={t(
            group ? "admin.users.groupName" : "admin.users.roleName",
          )}
          aria-label={t("admin.users.name")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      {group ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {choices(
            t("admin.users.members"),
            users.map((u) => ({ id: u.id, name: u.email })),
            members,
            setMembers,
          )}
          {choices(t("admin.users.assigned"), catalog.roles, roles, setRoles)}
        </div>
      ) : (
        <>
          <p className="text-muted-foreground">
            {t("admin.users.inheritHint")}
          </p>
          <div className="max-h-64 divide-y divide-border overflow-auto">
            {[{ id: null, name: t("admin.users.root") }, ...folders].map(
              (f) => {
                const entry = entries.find((e) => e.folderId === f.id);
                const value = entry?.effect === "deny" ? "deny" : entry?.level ?? "";
                const options = [
                  {
                    value: "",
                    label: t(
                      f.id ? "admin.users.inherit" : "admin.users.noEntry",
                    ),
                  },
                  ...["none", "view", "use", "edit", "manage", ...(f.id === null ? [] : ["deny"])].map((level) => ({
                    value: level,
                    label: t("admin.users.levels." + level),
                  })),
                ];
                return (
                  <div
                    className="flex items-center justify-between gap-2 py-2"
                    key={f.id ?? "root"}
                  >
                    <span className="truncate">{f.name}</span>
                    <CatalogSelectionField
                      labelClassName="sr-only"
                      label={f.name}
                      ariaLabel={f.name}
                      value={value}
                      options={options}
                      selectedLabel={
                        options.find((o) => o.value === value)?.label
                      }
                      onValueChange={(level) => {
                        setEntries((prev) => [
                          ...prev.filter((e) => e.folderId !== f.id),
                          ...(level === "deny" && f.id !== null
                            ? [{ folderId: f.id, effect: "deny" as const }]
                            : level ? [{ folderId: f.id, level }] : []),
                        ]);
                      }}
                    />
                  </div>
                );
              },
            )}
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
        ref={saveButton}
        disabled={busy || !name.trim()}
        onClick={() => void save()}
      >
        {t(group ? "admin.users.saveGroup" : "admin.users.saveRole")}
      </Button>
      <ContradictionDialog returnFocus={saveButton} warning={warning} busy={busy} onChange={() => setWarning(null)} onConfirm={() => void save(true)} />
    </section>
  );
}
