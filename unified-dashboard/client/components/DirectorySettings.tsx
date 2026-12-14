import { useTranslation } from "react-i18next";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../../packages/soul-ui/src/components/ui/select";
import { useState } from "react";
import {
  Button,
  Dialog,
  DialogPanel,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  Input,
  Switch,
} from "@seosoyoung/soul-ui";

const fields = ["url", "base", "upn", "account", "mail", "subject", "memberOf"] as const;
type Config = Record<(typeof fields)[number], string> & { enabled: boolean; chain: boolean };
type Mapping = { source_kind: string; issuer: string; external_group: string; group_id: string };
type Data = { config: Config; mappings: Mapping[]; groups: { id: string; name: string }[] };
const endpoint = "/api/admin/auth/directory";

export function DirectorySettings({ request }: { request: typeof fetch }) {
  const { t } = useTranslation();
  const [data, setData] = useState<Data>();
  const [rules, setRules] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load(showRules: boolean) {
    setBusy(true);
    setError("");
    setRules(showRules);
    try {
      const res = await request(endpoint);
      if (!res.ok) throw Error();
      setData(await res.json());
    } catch {
      setError(t("auth.directory.loadError"));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    setError("");
    try {
      const res = await request(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) {
        setError(res.status === 409 ? t("auth.directory.passwordRequired") : t("auth.directory.invalid"));
        return;
      }
      setData(undefined);
    } catch {
      setError(t("auth.directory.saveError"));
    } finally {
      setBusy(false);
    }
  }
  function patch(index: number, change: Partial<Mapping>) {
    if (data) setData({ ...data, mappings: data.mappings.map((m, i) => (i === index ? { ...m, ...change } : m)) });
  }
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold">{t("auth.directory.title")}</h3>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={() => void load(false)}>
          {t("auth.directory.settings")}
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => void load(true)}>
          {t("auth.directory.mappings")}
        </Button>
      </div>
      {!data && error && (
        <p role="alert" className="text-sm text-destructive-foreground">
          {error}
        </p>
      )}
      {data && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) {
              setData(undefined);
              setError("");
            }
          }}
        >
          <DialogPopup className="approved-dialog max-w-xl">
            <DialogHeader>
              <DialogTitle>{rules ? t("auth.directory.mappings") : t("auth.directory.settings")}</DialogTitle>
              <DialogDescription>
                {rules ? t("auth.directory.mappingDescription") : t("auth.directory.description")}
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <form
                id="directory-form"
                className="space-y-4 text-sm"
                onSubmit={(event) => {
                  event.preventDefault();
                  void save();
                }}
              >
                {rules ? (
                  <>
                    {data.mappings.map((m, i) => (
                      <fieldset key={i} className="space-y-3 rounded-floor border border-border p-3">
                        <div className="flex items-center justify-between gap-2">
                          <Select
                            modal={false}
                            value={m.source_kind}
                            onValueChange={(source) => {
                              if (source && source !== m.source_kind)
                                patch(i, {
                                  source_kind: source,
                                  issuer: source === "ldap" ? data.config.url : "",
                                });
                            }}
                          >
                            <SelectTrigger aria-label={t("auth.directory.source")} className="w-auto">
                              <SelectValue>
                                {m.source_kind === "ldap" ? t("auth.directory.ldap") : t("auth.directory.oidc")}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              <SelectItem value="ldap">{t("auth.directory.ldap")}</SelectItem>
                              <SelectItem value="oidc">{t("auth.directory.oidc")}</SelectItem>
                            </SelectPopup>
                          </Select>
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => setData({ ...data, mappings: data.mappings.filter((_, j) => j !== i) })}
                          >
                            {t("auth.directory.remove")}
                          </Button>
                        </div>
                        <label className="block space-y-1.5">
                          {m.source_kind === "ldap" ? t("auth.directory.url") : t("auth.directory.issuer")}
                          <Input
                            required
                            value={m.issuer}
                            onChange={(e) => patch(i, { issuer: e.target.value })}
                          />
                        </label>
                        <label className="block space-y-1.5">
                          {m.source_kind === "ldap" ? t("auth.directory.groupDn") : t("auth.directory.claim")}
                          <Input
                            required
                            value={m.external_group}
                            onChange={(e) => patch(i, { external_group: e.target.value })}
                          />
                        </label>
                        <div className="flex flex-col gap-1.5">
                          <label htmlFor={`directory-group-${i}`}>{t("auth.directory.group")}</label>
                          <Select
                            modal={false}
                            required
                            name={`group-${i}`}
                            value={m.group_id || null}
                            onValueChange={(id) => patch(i, { group_id: id ?? "" })}
                          >
                            <SelectTrigger id={`directory-group-${i}`}>
                              <SelectValue placeholder={t("auth.directory.choose")}>
                                {data.groups.find((g) => g.id === m.group_id)?.name}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {data.groups.map((g) => (
                                <SelectItem key={g.id} value={g.id}>
                                  {g.name}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        </div>
                      </fieldset>
                    ))}
                    {!data.groups.length && <p>{t("auth.directory.empty")}</p>}
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!data.groups.length}
                      onClick={() =>
                        setData({
                          ...data,
                          mappings: [
                            ...data.mappings,
                            { source_kind: "ldap", issuer: data.config.url, external_group: "", group_id: "" },
                          ],
                        })
                      }
                    >
                      {t("auth.directory.add")}
                    </Button>
                  </>
                ) : (
                  <>
                    <label className="flex items-center gap-2">
                      <Switch
                        checked={data.config.enabled}
                        onCheckedChange={(enabled) => setData({ ...data, config: { ...data.config, enabled } })}
                      />
                      {t("auth.directory.enabled")}
                    </label>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {fields.map((k) => (
                        <label
                          key={k}
                          className={k === "base" || k === "url" ? "space-y-1.5 sm:col-span-2" : "space-y-1.5"}
                        >
                          {k === "mail" ? t("auth.email") : t(`auth.directory.${k}`)}
                          <Input
                            required={data.config.enabled}
                            value={data.config[k]}
                            onChange={(e) => setData({ ...data, config: { ...data.config, [k]: e.target.value } })}
                          />
                        </label>
                      ))}
                    </div>
                    <label className="flex items-center gap-2">
                      <Switch
                        checked={data.config.chain}
                        onCheckedChange={(chain) => setData({ ...data, config: { ...data.config, chain } })}
                      />
                      {t("auth.directory.chain")}
                    </label>
                  </>
                )}
                {error && (
                  <p role="alert" className="text-destructive-foreground">
                    {error}
                  </p>
                )}
              </form>
            </DialogPanel>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setData(undefined);
                  setError("");
                }}
              >
                {t("auth.providers.cancel")}
              </Button>
              <Button disabled={busy} type="submit" form="directory-form">
                {t("auth.providers.save")}
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
    </section>
  );
}
