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

const fields = {
  url: "LDAPS URL",
  base: "Search base DN",
  upn: "Username (UPN)",
  account: "Account name",
  mail: "Email",
  subject: "Stable user ID",
  memberOf: "Group membership",
};
type Config = Record<keyof typeof fields, string> & { enabled: boolean; chain: boolean };
type Mapping = { source_kind: string; issuer: string; external_group: string; group_id: string };
type Data = { config: Config; mappings: Mapping[]; groups: { id: string; name: string }[] };
const endpoint = "/api/admin/auth/directory";

export function DirectorySettings({ request }: { request: typeof fetch }) {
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
      setError("Could not load directory settings.");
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
        setError(
          res.status === 409
            ? "Enable password login before changing LDAP settings."
            : "Check the LDAPS URL, attribute names and mapping rules.",
        );
        return;
      }
      setData(undefined);
    } catch {
      setError("Could not save directory settings.");
    } finally {
      setBusy(false);
    }
  }
  function patch(index: number, change: Partial<Mapping>) {
    if (data) setData({ ...data, mappings: data.mappings.map((m, i) => (i === index ? { ...m, ...change } : m)) });
  }
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold">Directory access</h3>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={() => void load(false)}>
          LDAP settings
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => void load(true)}>
          Group mappings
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
              <DialogTitle>{rules ? "Group mappings" : "LDAP settings"}</DialogTitle>
              <DialogDescription>
                {rules
                  ? "Match a directory group on each sign-in. Manual memberships stay unchanged."
                  : "Only active accounts with matching email addresses can sign in."}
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
                          <select
                            aria-label="Source"
                            className="rounded-floor border border-border bg-input px-3 py-2"
                            value={m.source_kind}
                            onChange={(e) =>
                              patch(i, {
                                source_kind: e.target.value,
                                issuer: e.target.value === "ldap" ? data.config.url : "",
                              })
                            }
                          >
                            <option value="ldap">LDAP</option>
                            <option value="oidc">OIDC</option>
                          </select>
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => setData({ ...data, mappings: data.mappings.filter((_, j) => j !== i) })}
                          >
                            Remove
                          </Button>
                        </div>
                        <label className="block space-y-1.5">
                          {m.source_kind === "ldap" ? "LDAPS URL" : "OIDC issuer"}
                          <Input
                            required
                            value={m.issuer}
                            onChange={(e) => patch(i, { issuer: e.target.value })}
                          />
                        </label>
                        <label className="block space-y-1.5">
                          {m.source_kind === "ldap" ? "Group DN" : "Group claim value"}
                          <Input
                            required
                            value={m.external_group}
                            onChange={(e) => patch(i, { external_group: e.target.value })}
                          />
                        </label>
                        <label className="flex flex-col gap-1.5">
                          Soulstream group
                          <select
                            required
                            className="rounded-floor border border-border bg-input px-3 py-2"
                            value={m.group_id}
                            onChange={(e) => patch(i, { group_id: e.target.value })}
                          >
                            <option value="">Select a group</option>
                            {data.groups.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      </fieldset>
                    ))}
                    {!data.groups.length && <p>Create a Soulstream group before adding a rule.</p>}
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
                      Add rule
                    </Button>
                  </>
                ) : (
                  <>
                    <label className="flex items-center gap-2">
                      <Switch
                        checked={data.config.enabled}
                        onCheckedChange={(enabled) => setData({ ...data, config: { ...data.config, enabled } })}
                      />
                      LDAP login
                    </label>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
                        <label
                          key={k}
                          className={k === "base" || k === "url" ? "space-y-1.5 sm:col-span-2" : "space-y-1.5"}
                        >
                          {fields[k]}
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
                      Include nested Active Directory groups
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
                Cancel
              </Button>
              <Button disabled={busy} type="submit" form="directory-form">
                Save
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
    </section>
  );
}
