import { MultiUserSection } from "./MultiUserSection";
import { Invitations } from "./Invitations";
import {RolesAndGroups,type Catalog} from "./RolesAndGroups";
import { checkContradictionResponse, ContradictionDialog, ContradictionWarning } from "./ContradictionsTab";
import { useTranslation } from "react-i18next";
import { adminTranslation, type AdminTranslate } from "./config/admin-translation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Edit, Trash2 } from "lucide-react";
import { V3ErrorNotice } from "../v3/V3ErrorNotice";
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  FrameLoading,
  Input,
  ScrollArea,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
} from "@seosoyoung/soul-ui";

interface DashboardUser {
  id:string;
  disabled: boolean;
  email: string;
  displayName: string | null;
  slackId?: string | null;
  isAdmin: boolean;
  roleIds: string[];
  createdAt: string;
  createdBy: string | null;
}

interface FolderSummary {
  id: string;
  name: string;
  parentFolderId?: string | null;
}

interface UsersResponse extends Catalog {
  users: DashboardUser[];
  folders: FolderSummary[];
}

interface UserFormState {
  disabled: boolean;
  email: string;
  displayName: string;
  slackId: string;
  isAdmin: boolean;
  roleIds: string[];
}

const EMPTY_FORM: UserFormState = {
  disabled: false,
  email: "",
  displayName: "",
  slackId: "",
  isAdmin: false,
  roleIds: [],
};

export function UserManagementTab({ active = true, onMultiUserSaved, isAdmin, request = fetch, initialEditor, onHandover, onOpenAccessExplain }: { active?: boolean; onMultiUserSaved?(enabled: boolean): void; isAdmin?: boolean; onHandover?: () => void; onOpenAccessExplain?: () => void; initialEditor?: "edit"; request?: typeof fetch } = {}) {
  const { t } = useTranslation();
  const initializedEditor = useRef(false);
  const saveInFlight = useRef(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [users, setUsers] = useState<DashboardUser[]>([]);
  const [catalog,setCatalog]=useState<Catalog>({roles:[],groups:[],assignments:[]});
  const [folders, setFolders] = useState<FolderSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<{ detail?: string } | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingEmail, setEditingEmail] = useState<string | null>(null);
  const [form, setForm] = useState<UserFormState>(EMPTY_FORM);

  const folderById = useMemo(
    () => new Map(catalog.roles.map((folder) => [folder.id, folder])),
    [catalog.roles],
  );

  const [refresh, setRefresh] = useState(0);
  const loadVersion = useRef(0);
  const load = async (background = false) => {
    const version = ++loadVersion.current;
    setLoading(true);
    setError(null);
    setLoadError(null);
    try {
      const res = await request("/api/admin/users", { credentials: "same-origin" });
      if (!res.ok) throw new Error(await readError(res));
      const data = (await res.json()) as UsersResponse;
      if (version !== loadVersion.current) return;
      setCatalog({settingsPages:data.settingsPages,roles:data.roles??[],groups:data.groups??[],assignments:data.assignments??[],agents:data.agents??[],categories:data.categories??[]});
      setUsers((data.users??[]).map(user=>({...user,roleIds:user.roleIds??[]})));
      setFolders(data.folders ?? []);
    } catch (err) {
      if (version !== loadVersion.current) return;
      if (background) setError(t("admin.users.loadError"));
      else setLoadError(err instanceof Error ? { detail: err.message } : {});
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const usersList = useRef<HTMLDivElement>(null);
  const saved = useRef(false);
  const openEdit = (user: DashboardUser) => {
    saved.current = false;
    setEditorError(null);
    setEditingEmail(user.email);
    setForm({
      email: user.email,
      displayName: user.displayName ?? "",
      slackId: user.slackId ?? "",
      isAdmin: user.isAdmin,
      disabled: user.disabled ?? false,
      roleIds: user.roleIds,
    });
    setEditorOpen(true);
  };

  useEffect(() => { if (!initialEditor || loading || initializedEditor.current || (initialEditor === "edit" && !users[0])) return; initializedEditor.current=true; if (users[0]) openEdit(users[0]); }, [initialEditor, loading, users]);

  const saveButton = useRef<HTMLButtonElement>(null);
  const [warning, setWarning] = useState<ContradictionWarning | null>(null);
  const save = async (confirmContradictions = false) => {
    if (!editingEmail || saveInFlight.current || !form.email.trim()) return;
    saveInFlight.current = true;
    setSaving(true);
    setEditorError(null);
    try {
      const previous = users.find(user => user.email === editingEmail)?.roleIds ?? [];
      const rolesChanged = JSON.stringify(previous) !== JSON.stringify(form.roleIds);
      const res = await request("/api/admin/users/" + encodeURIComponent(editingEmail), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          displayName: form.displayName.trim() || null,
          slackId: form.slackId,
          isAdmin: form.isAdmin,
          disabled: form.disabled,
          ...(rolesChanged ? { roleIds: form.roleIds, confirmContradictions } : {}),
        }),
      });
      if (!res.ok) {
        checkContradictionResponse(res.status, await res.clone().json().catch(() => null));
        throw new Error(await readError(res));
      }
      setWarning(null);
      saved.current = true;
      setEditorOpen(false);
      await load();
    } catch (err) {
      if (err instanceof ContradictionWarning) setWarning(err);
      else {
        setWarning(null);
        setEditorError(err instanceof Error ? (err.message === "LEGACY_SERVICE_ACCESS_ENABLED" ? t("admin.users.legacy") : err.message) : t("admin.users.saveError"));
      }
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };

  const remove = async (user: DashboardUser) => {
    if (!confirmUserRemoval(user.email, t)) return;
    setError(null);
    const res = await request(`/api/admin/users/${encodeURIComponent(user.email)}`, {
      method: "DELETE",
      credentials: "same-origin",
    });
    if (!res.ok) {
      setError(await readError(res));
      return;
    }
    await load();
  };

  const toggleFolder = (folderId: string) => {
    setForm((current) => {
      const next = new Set(current.roleIds);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return { ...current, roleIds: Array.from(next) };
    });
  };

  return (
    <div className="flex min-h-[420px] flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{t("admin.users.title")}</h3>
          <p className="text-xs text-muted-foreground">{t("admin.users.description")}</p>
        </div>
      </div>

      {isAdmin && <MultiUserSection request={request} onSaved={enabled => {
        onMultiUserSaved?.(enabled);
        setRefresh(value => value + 1);
        void load(true);
      }} />}
      <Invitations active={active} request={request} refresh={refresh} membersName={catalog.roles.find(role => role.systemKey === "members")?.name} />
      <RolesAndGroups onOpenAccessExplain={onOpenAccessExplain} unavailable={loading || !!loadError} catalog={catalog} folders={folders} users={users} request={request} reload={load}/>
      {error && (
        <div data-v3-selectable-content="true" className="rounded-floor border border-accent-red/40 bg-accent-red/10 px-3 py-2 text-sm text-destructive-foreground">
          {error}
        </div>
      )}

      <div ref={usersList} tabIndex={-1} className="min-w-0">
      {loadError !== null ? <V3ErrorNotice message={t("admin.users.loadError")} detail={loadError.detail ?? t("admin.users.loadDetail")} retryLabel={t("admin.users.retry")} onRetry={() => { void load(); }} /> : <div
        data-testid="user-management-table-scroll"
        className="overflow-x-auto rounded-floor border border-border"
      >
        <Table className="min-w-[720px]">
          <TableHeader>
            <TableRow>
              <TableHead>{t("admin.users.email")}</TableHead>
              <TableHead>{t("auth.slack.label")}</TableHead>
              <TableHead className="w-24">{t("admin.users.permissions")}</TableHead>
              <TableHead>{t("admin.users.directLabel")}</TableHead>
              <TableHead className="w-24 text-right">{t("admin.users.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={5}>
                  <FrameLoading inline label={t("admin.users.loading")} />
                </TableCell>
              </TableRow>
            ) : users.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="h-24 text-center text-muted-foreground">
                  {t("admin.users.empty")}
                </TableCell>
              </TableRow>
            ) : users.map((user) => (
              <TableRow key={user.email}>
                <TableCell>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium" data-v3-selectable-content="true">{user.email}</div>
                    {user.displayName && (
                      <div className="truncate text-xs text-muted-foreground" data-v3-selectable-content="true">{user.displayName}</div>
                    )}
                    {user.disabled && onHandover && (
                      <Button size="sm" variant="link" className="underline" onClick={onHandover}>
                        {t("settings.tabs.agent_owners.label")}
                      </Button>
                    )}
                  </div>
                </TableCell>
                <TableCell className="whitespace-nowrap">{user.slackId ?? "—"}</TableCell>
                <TableCell>
                  <Badge variant={user.isAdmin ? "default" : "secondary"} size="sm">
                    {user.isAdmin ? "admin" : "user"}
                  </Badge>
                </TableCell>
                <TableCell>
                  <FolderBadges user={user} folderById={folderById} />
                </TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1">
                    <Button variant="ghost" size="icon" title="Edit user" onClick={() => openEdit(user)}>
                      <Edit className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" title="Delete user" onClick={() => void remove(user)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>}
      </div>

      <Dialog open={editorOpen} onOpenChange={(next) => { if (!saveInFlight.current) setEditorOpen(next); }}>
        <DialogPopup finalFocus={() => saved.current ? usersList.current : true} className="approved-dialog max-w-xl" closeProps={{ disabled: saving }}>
          <DialogHeader>
            <DialogTitle>{t("admin.users.edit")}</DialogTitle>
            <DialogDescription>{t("admin.users.editorDescription")}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-4">
              {editorError && <div role="alert" className="text-sm text-destructive-foreground" data-v3-selectable-content="true">{editorError}</div>}
              <label className="block space-y-1.5">
                <span className="text-sm font-medium text-muted-foreground">{t("admin.users.email")}</span>
                <Input
                  value={form.email}
                  autoFocus
                  disabled={saving || editingEmail !== null}
                  onChange={(event) => setForm((current) => ({ ...current, email: event.target.value }))}
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-sm font-medium text-muted-foreground">{t("admin.users.name")}</span>
                <Input
                  disabled={saving}
                  value={form.displayName}
                  onChange={(event) => setForm((current) => ({ ...current, displayName: event.target.value }))}
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-sm font-medium text-muted-foreground">{t("auth.slack.label")}</span>
                <Input disabled={saving} value={form.slackId} onChange={event => setForm(current => ({ ...current, slackId: event.target.value }))} />
              </label>
              <div className="flex items-center justify-between rounded-floor border border-border px-3 py-2">
                <span className="text-sm font-medium">Admin</span>
                <Switch
                  disabled={saving}
                  checked={form.isAdmin}
                  onCheckedChange={(checked) => setForm((current) => ({ ...current, isAdmin: Boolean(checked) }))}
                />
              </div>
              {editingEmail && <div className="flex items-center justify-between rounded-floor border border-border px-3 py-2">
                <span id="user-disabled-label" className="text-sm font-medium">{t("admin.users.disabled", { defaultValue: "Disabled" })}</span>
                <Switch aria-labelledby="user-disabled-label" disabled={saving} checked={form.disabled}
                  onCheckedChange={(checked) => setForm((current) => ({ ...current, disabled: Boolean(checked) }))} />
              </div>}
              {editingEmail && users.some(user => user.email === editingEmail && Boolean(user.disabled) !== form.disabled) && (
                <p className="text-sm text-muted-foreground">
                  {t(form.disabled ? "admin.handover.off" : "admin.handover.on")}
                </p>
              )}
              <div className={cn("space-y-2", form.isAdmin && "opacity-50")}>
                <div className="text-sm font-medium text-muted-foreground">{t("admin.users.directLabel")}</div>
                <p className="text-sm text-muted-foreground">{form.isAdmin ? t("admin.users.adminAccess") : t("admin.users.directRoles")}</p>
                <ScrollArea className="h-48 rounded-floor border border-border">
                  <div className="space-y-1 p-2">
                    {catalog.roles.map((folder) => (
                      <label
                        key={folder.id}
                        className="flex cursor-pointer items-center gap-2 rounded-floor px-2 py-1.5 text-sm hover:bg-muted/40"
                      >
                        <Checkbox
                          checked={form.roleIds.includes(folder.id)}
                          disabled={saving || form.isAdmin}
                          onCheckedChange={() => toggleFolder(folder.id)}
                        />
                        <span className="min-w-0 truncate">{folder.name}</span>
                      </label>
                    ))}
                    {catalog.roles.length === 0 && (
                      <div className="py-8 text-center text-sm text-muted-foreground">{t("admin.users.noRoles")}</div>
                    )}
                  </div>
                </ScrollArea>
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" size="sm" disabled={saving} onClick={() => { if (!saveInFlight.current) setEditorOpen(false); }}>
              {t("admin.users.cancel")}
            </Button>
            <Button ref={saveButton} size="sm" disabled={saving || !form.email.trim()} onClick={() => void save()}>
              {saving ? t("admin.users.saving") : t("admin.users.save")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <ContradictionDialog returnFocus={saveButton} warning={warning} busy={saving} onChange={() => setWarning(null)} onConfirm={() => void save(true)} />
    </div>
  );
}

function FolderBadges({
  user,
  folderById,
}: {
  user: DashboardUser;
  folderById: Map<string, FolderSummary>;
}) {
  const { t } = useTranslation();
  if (user.isAdmin || user.roleIds.length === 0) {
    return <span className="text-xs text-muted-foreground">{user.isAdmin ? t("admin.users.all") : t("admin.users.noDirectRoles")}</span>;
  }
  return (
    <div className="flex flex-wrap gap-1">
      {user.roleIds.map((folderId) => {
        const folder = folderById.get(folderId);
        return (
          <Badge key={folderId} variant={folder ? "secondary" : "outline"} size="sm">
            {folder?.name ?? t("admin.users.removedRole")}
          </Badge>
        );
      })}
    </div>
  );
}

async function readError(res: Response): Promise<string> {
  const data = await res.json().catch(() => null) as { detail?: unknown } | null;
  if (typeof data?.detail === "string") return data.detail;
  return `HTTP ${res.status}`;
}

export function confirmUserRemoval(email: string, t: AdminTranslate = adminTranslation()) {
  return window.confirm(t("admin.users.confirmRemove", { email }));
}
