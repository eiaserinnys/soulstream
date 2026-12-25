import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import { inputClassName } from "../AgentAtomContextFields";
import { SettingSelectRow } from "./SettingFieldWidget";

export type AtomProfile = {
  id: string; name: string; agents: string[]; enabled: boolean;
  current: "shared" | "own" | "other" | "none";
  follow: { kind: "nobody" | "user" | "group"; id: string | null; name: string | null; state: "ok" | "disabled" | "missing" };
};
export type AtomPerson = { id: string; name: string; email: string; admin: boolean };
export type AtomGroup = { id: string; name: string };
type Choice = { profileId: string; enabled: boolean; follow?: { kind: string; id?: string } };

export function AtomProfileKeys({ profiles, people, groups, busy, save }: {
  profiles: AtomProfile[];
  /** Absent without a connection. Then a profile can only be turned off. */
  people?: AtomPerson[]; groups?: AtomGroup[];
  busy: boolean; save(choice: Choice): Promise<boolean>;
}) {
  const { t } = useTranslation();
  const tr = (key: string, values?: Record<string, string>) => t(`settings.atom.keys.${key}`, values);
  const [editing, setEditing] = useState<string>();
  const [own, setOwn] = useState(false);
  const [follow, setFollow] = useState("");

  function edit({ id, enabled, follow }: AtomProfile) {
    const value = follow.kind === "nobody" ? "nobody" : `${follow.kind}:${follow.id}`;
    const offered = follow.kind === "nobody" || (follow.kind === "user" ? people : groups)?.some(row => row.id === follow.id);
    setEditing(id);
    setOwn(enabled);
    setFollow(enabled && offered ? value : "");
  }

  async function submit(event: FormEvent<HTMLFormElement>, profileId: string) {
    event.preventDefault();
    const [kind, id] = follow.split(":");
    if (await save({ profileId, enabled: own, ...(own && { follow: { kind, ...(id && { id }) } }) })) setEditing(undefined);
  }

  return <section className="space-y-2" aria-label={tr("title")}>
    <h3 className="font-semibold">{tr("title")}</h3>
    <p>{tr("intro")}</p>
    <ul className="space-y-2">
      {profiles.map(profile => <li key={profile.id} className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 break-words">
            <div className="font-medium">{profile.name}</div>
            <div>{profile.agents.length ? profile.agents.join(", ") : tr("noAgents")}</div>
            <div>{tr(`state.${profile.enabled ? "on" : "off"}.${profile.current}`)}</div>
            {profile.enabled && <div>{tr(`follow.${profile.follow.kind === "nobody" ? "nobody" : profile.follow.state}`, { name: profile.follow.name ?? "" })}</div>}
          </div>
          {people && groups ? editing !== profile.id && (profile.enabled || profile.current !== "none") &&
            <Button variant="outline" disabled={busy} aria-label={tr("changeNamed", { profile: profile.name })} onClick={() => edit(profile)}>{t("settings.atom.change")}</Button>
            : profile.enabled && <Button variant="outline" disabled={busy} aria-label={tr("turnOffNamed", { profile: profile.name })}
              onClick={() => void save({ profileId: profile.id, enabled: false })}>{tr("turnOff")}</Button>}
        </div>
        {people && groups && editing === profile.id && <form className="space-y-2" aria-label={profile.name} onSubmit={event => void submit(event, profile.id)}>
          <label className="flex items-center gap-2">
            <input type="checkbox" autoFocus checked={own} onChange={event => setOwn(event.target.checked)} />
            {tr("own")}
          </label>
          {own && <SettingSelectRow label={tr("followLabel")}>{id =>
            <select id={id} required value={follow} onChange={event => setFollow(event.target.value)} className={inputClassName}>
              <option value="">{tr("pick")}</option>
              <option value="nobody">{tr("nobody")}</option>
              {people.length > 0 && <optgroup label={tr("people")}>
                {people.map(person => <option key={person.id} value={`user:${person.id}`}>
                  {tr(person.admin ? "admin" : "person", { name: person.name !== person.email ? `${person.name} (${person.email})` : person.email })}
                </option>)}
              </optgroup>}
              {groups.length > 0 && <optgroup label={tr("groups")}>
                {groups.map(group => <option key={group.id} value={`group:${group.id}`}>{group.name}</option>)}
              </optgroup>}
            </select>
          }</SettingSelectRow>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || (own && !follow)}>{tr("save")}</Button>
            <Button type="button" variant="outline" onClick={() => setEditing(undefined)}>{t("settings.atom.cancel")}</Button>
          </div>
        </form>}
      </li>)}
    </ul>
  </section>;
}
