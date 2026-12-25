import { DirectorySettings } from "./DirectorySettings";
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle, FrameLoading, Input, Switch, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@seosoyoung/soul-ui";

type Provider = { id: string; name: string; issuer: string; clientId: string; enabled: boolean; callbackOrigin?: string | null; callbackUrl: string };
type Form = Provider & { clientSecret: string; callbackOrigin: string };

function previewCallbackUrl(form: Form, defaultOrigin: string): string {
  try {
    const requestedOrigin = form.callbackOrigin.trim();
    const origin = new URL(requestedOrigin || defaultOrigin || new URL(form.callbackUrl).origin);
    if (requestedOrigin && (origin.protocol !== "https:" || (requestedOrigin !== origin.origin && requestedOrigin !== origin.origin + "/"))) return "";
    return new URL(new URL(form.callbackUrl).pathname, origin).href;
  } catch {
    return "";
  }
}

export function LoginSettingsTab({ request = fetch, userSlackId, userEmail, isAdmin = true, onEmailChanged }: { request?: typeof fetch; userSlackId?: string | null; userEmail?: string; isAdmin?: boolean; onEmailChanged?: () => Promise<void> }) {
  const { t } = useTranslation();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [defaultCallbackOrigin, setDefaultCallbackOrigin] = useState("");
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [legacy, setLegacy] = useState(false);
  const [passwordEnabled, setPasswordEnabled] = useState<boolean | null>(null);
  const [passwordConfigured, setPasswordConfigured] = useState<boolean | null>(null);
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const loadPassword = async () => {
    try {
      const response = await request("/api/admin/auth/password-login", { credentials: "same-origin" });
      if (!response.ok) throw new Error();
      const { legacyServiceAccess, password_login_enabled: value, password_configured: configured } = await response.json();
      if (typeof value !== "boolean" || typeof configured !== "boolean") throw new Error();
      setLegacy(legacyServiceAccess === true);
      setPasswordEnabled(value);
      setPasswordConfigured(configured);
      setPasswordError(null);
    } catch { setPasswordError(t("auth.passwordSettings.error")); }
  };
  const changePassword = async (enabled: boolean) => {
    setPasswordSaving(true); setPasswordError(null);
    try {
      const response = await request("/api/admin/auth/password-login", { method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password_login_enabled: enabled }) });
      if (response.status === 409) {
        const body = await response.json().catch(() => ({}));
        if (body.code === "password_not_configured") { setPasswordConfigured(false); setPasswordEnabled(false); throw new Error(t("auth.passwordSettings.notConfigured")); }
        throw new Error(t("auth.passwordSettings.needsExternal"));
      }
      if (!response.ok) throw new Error(t("auth.passwordSettings.error"));
      setPasswordEnabled((await response.json()).password_login_enabled);
    } catch (cause) { setPasswordError(cause instanceof Error ? cause.message : t("auth.passwordSettings.error")); }
    finally { setPasswordSaving(false); }
  };
  const [slackId, setSlackId] = useState(userSlackId ?? "");
  const [slackState, setSlackState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  useEffect(() => { setSlackId(userSlackId ?? ""); }, [userSlackId, userEmail]);
  const saveSlackId = async (event: FormEvent) => {
    event.preventDefault();
    setSlackState("saving");
    try {
      const response = await request("/api/auth/me/slack-id", { method: "PATCH", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slackId }) });
      if (!response.ok) throw new Error();
      setSlackId(slackId.trim());
      await onEmailChanged?.();
      setSlackState("saved");
    } catch { setSlackState("error"); }
  };
  const [email, setEmail] = useState(userEmail ?? "");
  const [emailSaving, setEmailSaving] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailSaved, setEmailSaved] = useState(false);
  const [availableProviders, setAvailableProviders] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => { setEmail(userEmail ?? ""); }, [userEmail]);

  const load = async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const response = await request(isAdmin ? "/api/admin/oidc-providers" : "/api/auth/config", { credentials: "same-origin" });
      if (!response.ok) throw new Error(t("auth.providers.error"));
      const data = await response.json();
      if (isAdmin) {
        const rows = data.providers as Provider[];
        setProviders(rows);
        setDefaultCallbackOrigin(data.defaultCallbackOrigin ?? "");
        setAvailableProviders(rows.filter(provider => provider.enabled));
      } else setAvailableProviders(data.oidcProviders ?? []);
    } catch (cause) { setLoadFailed(true); setError(cause instanceof Error ? cause.message : t("auth.providers.error")); }
    finally { setLoading(false); }
  };
  const changeEmail = async (event: FormEvent) => {
    event.preventDefault();
    if (emailSaving) return;
    setEmailSaving(true); setEmailError(null); setEmailSaved(false);
    try {
      const response = await request("/api/auth/me/email", { method: "PATCH", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
      if (!response.ok) throw new Error(t(response.status === 409 ? "auth.account.emailInUse" : response.status === 422 ? "auth.account.emailUnverified" : "auth.account.emailError"));
      const result = await response.json();
      setEmail(result.email);
      await onEmailChanged?.();
      setEmailSaved(true);
    } catch (cause) { setEmailError(cause instanceof Error ? cause.message : t("auth.account.emailError")); }
    finally { setEmailSaving(false); }
  };
  useEffect(() => { void load(); if (isAdmin) void loadPassword(); }, []);

  const create = async () => {
    setError(null);
    try {
      const response = await request("/api/admin/oidc-providers/new", { credentials: "same-origin" });
      if (!response.ok) throw new Error(t("auth.providers.error"));
      const draft = await response.json();
      setDefaultCallbackOrigin(draft.defaultCallbackOrigin ?? new URL(draft.callbackUrl).origin);
      setEditing(false);
      setCopied(false);
      setForm({ id: draft.id, callbackUrl: draft.callbackUrl, callbackOrigin: "", name: "", issuer: "", clientId: "", clientSecret: "", enabled: true });
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("auth.providers.error")); }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!form || saving) return;
    setSaving(true); setError(null);
    try {
      const response = await request(editing ? `/api/admin/oidc-providers/${encodeURIComponent(form.id)}` : "/api/admin/oidc-providers", {
        method: editing ? "PATCH" : "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...form, callbackOrigin: form.callbackOrigin.trim() || null }),
      });
      if (!response.ok) throw new Error(t(response.status === 409 ? "auth.providers.changeNeedsPassword" : "auth.providers.error"));
      setForm(null);
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("auth.providers.error")); }
    finally { setSaving(false); }
  };
  const remove = async (provider: Provider) => {
    if (!window.confirm(t("auth.providers.deleteConfirm"))) return;
    setError(null);
    try {
      const response = await request(`/api/admin/oidc-providers/${encodeURIComponent(provider.id)}`, { method: "DELETE", credentials: "same-origin" });
      if (!response.ok) throw new Error(t("auth.providers.error"));
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("auth.providers.error")); }
  };
  const callbackUrl = form ? previewCallbackUrl(form, defaultCallbackOrigin) : "";
  return <div className="flex min-h-[420px] flex-col gap-3">
    <p className="text-sm text-muted-foreground">{t("admin.users.tailscale")} · {t("admin.users.single")}</p>
    {isAdmin && legacy && <p role="status" className="rounded-floor border border-border p-3 text-sm">{t("admin.users.legacy")}</p>}
    {userEmail && <section className="space-y-3" aria-label={t("auth.account.title")}>
      <h3 className="text-sm font-semibold">{t("auth.account.title")}</h3>
      <form onSubmit={event => void changeEmail(event)} className="space-y-2">
        <label htmlFor="account-email" className="block text-sm font-medium">{t("auth.account.email")}</label><div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center"><Input id="account-email" className="min-w-0" type="email" autoComplete="email" required value={email} disabled={emailSaving} onChange={event => { setEmail(event.target.value); setEmailSaved(false); }} /><Button type="submit" variant="outline" className="self-end" disabled={emailSaving}>{t("auth.account.changeEmail")}</Button></div>
        {emailError && <p role="alert" className="text-sm text-destructive-foreground">{emailError}</p>}
        {emailSaved && <p role="status" className="text-sm">{t("auth.account.emailSaved")}</p>}
      </form>
      <form className="space-y-2" onSubmit={saveSlackId}>
        <label htmlFor="account-slack" className="block text-sm font-medium">{t("auth.slack.label")}</label>
        <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
          <Input id="account-slack" className="min-w-0" autoComplete="off" value={slackId} disabled={slackState === "saving"} onChange={event => { setSlackId(event.target.value); setSlackState("idle"); }} />
          <Button type="submit" variant="outline" className="self-end" disabled={slackState === "saving"}>{t("auth.slack.save")}</Button>
        </div>
        {slackState === "error" && <p role="alert" className="text-sm text-destructive-foreground">{t("auth.slack.error")}</p>}
        {slackState === "saved" && <p role="status" className="text-sm">{t("auth.slack.saved")}</p>}
      </form>
      {availableProviders.map(provider => <div key={provider.id} className="flex items-center justify-between gap-2"><span className="text-sm">{provider.name}</span><Button variant="outline" onClick={() => window.location.assign(`/api/auth/link/oidc/${encodeURIComponent(provider.id)}/start`)}>{t("auth.account.link")}</Button></div>)}
    </section>}
    {isAdmin && <>
    <label className="flex items-center gap-2"><Switch checked={passwordEnabled ?? false} disabled={passwordSaving || passwordEnabled === null || !passwordConfigured} onCheckedChange={enabled => void changePassword(enabled)} />{t("auth.passwordSettings.title")}</label>
    <p className="text-sm text-muted-foreground">{t("auth.passwordSettings.scope")}</p>
    {passwordConfigured === false && <p className="text-sm text-muted-foreground">{t("auth.passwordSettings.notConfigured")}</p>}
    {passwordError && <div role="alert" className="text-sm text-destructive-foreground">{passwordError}{passwordEnabled === null && <Button size="sm" variant="ghost" onClick={() => void loadPassword()}>{t("auth.providers.retry")}</Button>}</div>}
    <div className="flex items-center justify-between gap-2"><div><h3 className="text-sm font-semibold">{t("auth.providers.title")}</h3><p className="text-xs text-muted-foreground">{t("auth.providers.description")}</p></div><Button size="sm" onClick={() => void create()}>{t("auth.providers.add")}</Button></div>
    {error && <div role="alert" className="text-sm text-destructive-foreground">{error}{loadFailed && <Button size="sm" variant="ghost" onClick={() => { setError(null); void load(); }}>{t("auth.providers.retry")}</Button>}</div>}
    <div className="rounded-floor border border-border"><Table className="table-auto"><TableHeader><TableRow><TableHead className="w-full sm:w-1/3">{t("auth.providers.name")}</TableHead><TableHead className="hidden sm:table-cell">{t("auth.providers.issuer")}</TableHead><TableHead className="hidden sm:table-cell">{t("auth.providers.enabled")}</TableHead><TableHead className="w-px" /></TableRow></TableHeader><TableBody>
      {loading ? <TableRow><TableCell colSpan={4}><FrameLoading inline label={t("auth.providers.loading")} /></TableCell></TableRow> : loadFailed ? null : providers.length === 0 ? <TableRow><TableCell colSpan={4}>{t("auth.providers.empty")}</TableCell></TableRow> : providers.map(provider => <TableRow key={provider.id}><TableCell className="max-w-0"><span className="block truncate" title={provider.name}>{provider.name}</span><span className="block truncate text-muted-foreground sm:hidden" title={provider.issuer}>{provider.issuer}</span></TableCell><TableCell className="hidden max-w-0 truncate sm:table-cell" title={provider.issuer}>{provider.issuer}</TableCell><TableCell className="hidden sm:table-cell">{provider.enabled ? "✓" : "—"}</TableCell><TableCell className="whitespace-nowrap"><Button variant="ghost" size="sm" onClick={() => { setEditing(true); setCopied(false); setForm({ ...provider, clientSecret: "", callbackOrigin: provider.callbackOrigin ?? "" }); }}>{t("auth.providers.edit")}</Button><Button variant="ghost" size="sm" onClick={() => void remove(provider)}>{t("auth.providers.delete")}</Button></TableCell></TableRow>)}
    </TableBody></Table></div>
    <ClientSettings request={request} />
    <DirectorySettings request={request} />
    <Dialog open={form !== null} onOpenChange={open => { if (!open && !saving) setForm(null); }}><DialogPopup className="approved-dialog max-w-xl"><DialogHeader><DialogTitle>{t(editing ? "auth.providers.edit" : "auth.providers.add")}</DialogTitle><DialogDescription>{t("auth.providers.description")}</DialogDescription></DialogHeader><DialogPanel>
      {form && <form id="oidc-provider-form" onSubmit={event => void save(event)} className="space-y-4">
        {error && <p role="alert" className="text-sm text-destructive-foreground">{error}</p>}
        {(["name", "issuer", "clientId", "clientSecret"] as const).map(field => <label key={field} className="block space-y-1.5"><span className="text-sm font-medium text-muted-foreground">{t(`auth.providers.${field}`)}</span><Input name={field} type={field === "clientSecret" ? "password" : field === "issuer" ? "url" : "text"} value={form[field]} required={field !== "clientSecret" || !editing} onChange={event => setForm({ ...form, [field]: event.target.value })} />{field === "clientSecret" && editing && <span className="text-xs text-muted-foreground">{t("auth.providers.secretHelp")}</span>}</label>)}
        {form.issuer.startsWith("https://login.microsoftonline.com/") && <p className="text-xs text-muted-foreground">{t("auth.providers.entraHelp")}</p>}
        <label className="block space-y-1.5">
          <span className="text-sm font-medium text-muted-foreground">{t("auth.providers.callbackOrigin")}</span>
          <Input name="callbackOrigin" type="url" placeholder={defaultCallbackOrigin} value={form.callbackOrigin} onChange={event => { setCopied(false); setForm({ ...form, callbackOrigin: event.target.value }); }} />
          <span className="text-sm text-muted-foreground">{t("auth.providers.callbackOriginHelp")}</span>
        </label>
        <div className="space-y-1.5"><span className="text-sm font-medium text-muted-foreground">{t("auth.providers.callback")}</span><div className="flex items-start gap-2"><code data-testid="oidc-callback-url" className="min-w-0 flex-1 break-all rounded-floor border border-border px-3 py-2 text-sm" data-v3-selectable-content="true">{callbackUrl}</code><Button type="button" variant="outline" disabled={!callbackUrl} onClick={() => { void navigator.clipboard.writeText(callbackUrl).then(() => setCopied(true)).catch(() => setError(t("auth.providers.error"))); }}>{t(copied ? "auth.providers.copied" : "auth.providers.copy")}</Button></div></div>
        <label className="flex items-center gap-2"><Switch checked={form.enabled} onCheckedChange={enabled => setForm({ ...form, enabled })} />{t("auth.providers.enabled")}</label>
      </form>}
    </DialogPanel><DialogFooter><Button variant="outline" onClick={() => setForm(null)} disabled={saving}>{t("auth.providers.cancel")}</Button><Button type="submit" form="oidc-provider-form" disabled={saving || !callbackUrl}>{t("auth.providers.save")}</Button></DialogFooter></DialogPopup></Dialog>
    </>}
  </div>;
}

type WebClient = {
  id: string;
  client_id: string;
  name: string;
  redirect_uris: string[];
  token_endpoint_auth_method: string;
  enabled: boolean;
  first_party: boolean;
  allowAdminDirectory?: boolean;
  allowAuditIngest?: boolean;
  allowMcp?: boolean;
};
const clientPath = "/api/admin/oidc-clients";

function ClientSettings({ request }: { request: typeof fetch }) {
  const { t } = useTranslation();
  const [clients, setClients] = useState<WebClient[] | null>(null);
  const [form, setForm] = useState<WebClient | null>(null);
  const [issued, setIssued] = useState<{ client_id: string; client_secret: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState<"client_id" | "client_secret" | null>(null);

  async function submit(method: string, suffix = "", body?: object) {
    setBusy(true);
    setError(false);
    try {
      if (method !== "GET") {
        const response = await request(clientPath + suffix, {
          method, ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
        });
        if (!response.ok) throw new Error();
        if (method === "POST") {
          setCopied(null);
          setIssued(await response.json());
        }
        setForm(null);
      }
      const response = await request(clientPath);
      if (!response.ok) throw new Error();
      setClients((await response.json()).clients);
    } catch { setError(true); }
    finally { setBusy(false); }
  }

  const alert = error && <p role="alert" className="text-sm text-destructive-foreground">{t("auth.clients.error")}</p>;
  return <section className="space-y-3">
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">{t("auth.clients.title")}</h3>
      <Button size="sm" disabled={busy} aria-expanded={clients !== null} onClick={() => clients ? setClients(null) : void submit("GET")}>
        {t(clients ? "auth.clients.close" : "auth.clients.manage")}
      </Button>
    </div>
    {!form && !issued && alert}
    {clients && <>
      {clients.map(client => <div key={client.id} className="flex flex-wrap items-center justify-between gap-2 rounded-floor border border-border p-3 text-sm">
        <div className="min-w-0"><div className="break-all font-medium">{client.name} {!client.enabled && t("auth.clients.disabled")}</div>
          <div className="break-all text-muted-foreground">{client.client_id}</div></div>
        <div className="flex flex-wrap items-center">
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setForm(client)}>{t("auth.clients.edit")}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
            if (window.confirm(t("auth.clients.replace"))) void submit("POST", "/" + client.id + "/rotate-secret");
          }}>{t("auth.clients.rotate")}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
            if (window.confirm(t("auth.clients.remove"))) void submit("DELETE", "/" + client.id);
          }}>{t("auth.providers.delete")}</Button>
        </div>
      </div>)}
      <Button size="sm" disabled={busy} onClick={() => setForm({ id: "", client_id: "", name: "", redirect_uris: [""], enabled: true, first_party: false, allowAdminDirectory: false, allowAuditIngest: false, allowMcp: false, token_endpoint_auth_method: "client_secret_basic" })}>{t("auth.clients.add")}</Button>
    </>}
    <Dialog open={!!form || !!issued} onOpenChange={open => {
      if (!open && !busy) { setIssued(null); setForm(null); setError(false); }
    }}><DialogPopup className="approved-dialog max-w-xl">
      <DialogHeader>
        <DialogTitle>{t(issued ? "auth.providers.clientSecret" : form?.id ? "auth.clients.edit" : "auth.clients.add")}</DialogTitle>
        <DialogDescription>{t(issued ? "auth.clients.once" : "auth.clients.help")}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {alert}
        {issued && <div className="space-y-4">
          {(["client_id", "client_secret"] as const).map(field => {
            const label = t(field === "client_id" ? "auth.providers.clientId" : "auth.providers.clientSecret");
            const action = t(copied === field ? "auth.providers.copied" : "auth.providers.copy");
            return <div key={field} className="space-y-1.5">
              <span className="text-sm font-medium text-muted-foreground">{label}</span>
              <div className="flex items-start gap-2">
                <code className="min-w-0 flex-1 break-all rounded-floor border border-border px-3 py-2 text-sm" data-v3-selectable-content="true">{issued[field]}</code>
                <Button type="button" variant="outline" aria-label={action + " " + label} onClick={async () => {
                  try { await navigator.clipboard.writeText(issued[field]); setCopied(field); }
                  catch { setError(true); }
                }}>{action}</Button>
              </div>
            </div>;
          })}
        </div>}
        {form && <form id="web-client" className="space-y-4" onSubmit={event => {
          event.preventDefault();
          const { id, client_id, ...values } = form;
          if (!busy) void submit(id ? "PATCH" : "POST", id ? "/" + id : "", values);
        }}>
          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-muted-foreground">{t("auth.providers.name")}</span>
            <Input required name="name" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
          {form.redirect_uris.map((uri, index) => <div className="flex items-end gap-2" key={index}>
            <label className="block min-w-0 flex-1 space-y-1.5">
              <span className="text-sm font-medium text-muted-foreground">{t("auth.clients.uri")}</span>
              <Input required type="url" name="redirect" placeholder="https://example.com/callback" value={uri}
                onChange={e => setForm({ ...form, redirect_uris: form.redirect_uris.map((v,i) => i === index ? e.target.value : v) })} />
            </label>
            {form.redirect_uris.length > 1 && <Button type="button" size="sm" variant="ghost" onClick={() => setForm({ ...form, redirect_uris: form.redirect_uris.filter((_,i) => i !== index) })}>{t("auth.providers.delete")}</Button>}
          </div>)}
          <Button type="button" size="sm" variant="ghost" onClick={() => setForm({ ...form, redirect_uris: [...form.redirect_uris, ""] })}>+ {t("auth.clients.uri")}</Button>
          <label className="flex items-center gap-2"><Switch checked={form.token_endpoint_auth_method === "client_secret_post"} onCheckedChange={post => setForm({ ...form, token_endpoint_auth_method: post ? "client_secret_post" : "client_secret_basic" })} />{form.token_endpoint_auth_method}</label>
          <label className="flex items-center gap-2"><Switch checked={form.first_party} onCheckedChange={first_party => setForm({ ...form, first_party })} />{t("auth.clients.trusted")}</label>
          <label className="flex items-center gap-2"><Switch checked={form.allowAdminDirectory ?? false} onCheckedChange={allowAdminDirectory => setForm({ ...form, allowAdminDirectory })} />{t("auth.slack.directory")}</label>
          <label className="flex items-center gap-2"><Switch checked={form.allowAuditIngest ?? false} onCheckedChange={allowAuditIngest => setForm({ ...form, allowAuditIngest })} />{t("auth.clients.auditIngest")}</label>
          <label className="flex items-center gap-2"><Switch checked={form.allowMcp ?? false} onCheckedChange={allowMcp => setForm({ ...form, allowMcp })} />{t("auth.clients.allowMcp")}</label>
          <label className="flex items-center gap-2"><Switch checked={form.enabled} onCheckedChange={enabled => setForm({ ...form, enabled })} />{t("auth.providers.enabled")}</label>
        </form>}
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={() => { setForm(null); setIssued(null); setError(false); }}>{t(issued ? "auth.clients.close" : "auth.providers.cancel")}</Button>
        {form && <Button disabled={busy} type="submit" form="web-client">{t("auth.providers.save")}</Button>}
      </DialogFooter>
    </DialogPopup></Dialog>
  </section>;
}
