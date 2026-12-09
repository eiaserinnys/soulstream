import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, X } from "lucide-react";
import { Button, DashboardIconCap, Input } from "@seosoyoung/soul-ui";

import { BUILTIN_GROUP, groupTools, toolGroupKey } from "../../../../packages/wire-schema/src/agent_profile";
import "./agent-settings.css";

export function ToolList({ name, label, items, onChange }: {
  name: string;
  label: string;
  items: string[];
  onChange(items: string[]): void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState("");
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const root = useRef<HTMLDivElement>(null);
  const addInput = useRef<HTMLInputElement>(null);
  const removedAt = useRef<number | null>(null);
  const needle = query.trim().toLocaleLowerCase();
  const groups = groupTools(needle ? items.filter((item) => item.toLocaleLowerCase().includes(needle)) : items);
  const total = groups.length;
  const isOpen = (key: string) => Boolean(needle) || (toggled.get(key) ?? (key === BUILTIN_GROUP || total === 1));
  const searchPlaceholder = t("agents.editor.search", { count: items.length });

  useLayoutEffect(() => {
    const index = removedAt.current;
    if (index === null) return;
    removedAt.current = null;
    const buttons = root.current!.querySelectorAll<HTMLButtonElement>("[data-tool] button");
    (buttons[Math.min(index, buttons.length - 1)] ?? addInput.current)?.focus();
  }, [items]);

  const add = () => {
    const value = adding.trim();
    if (!value) return;
    setAdding("");
    setQuery("");
    setToggled((current) => new Map(current).set(toolGroupKey(value), true));
    if (!items.includes(value)) onChange([...items, value]);
    addInput.current?.focus();
  };
  const remove = (value: string, button: HTMLButtonElement) => {
    removedAt.current = Array.from(root.current!.querySelectorAll("[data-tool] button")).indexOf(button);
    onChange(items.filter((item) => item !== value));
  };

  return (
    <div ref={root} className="agent-tool-list" data-testid={`tool-list-${name}`}>
      <div className="agent-tool-controls">
        <Input type="search" aria-label={t("agents.profile.toolLimit.searchIn", { list: label, count: items.length })}
          placeholder={searchPlaceholder} value={query} onChange={(event) => setQuery(event.target.value)} />
        <div className="agent-tool-add">
          <Input ref={addInput} aria-label={t("agents.profile.toolLimit.addInput", { list: label })} placeholder={t("agents.profile.toolLimit.addPlaceholder")}
            value={adding} onChange={(event) => setAdding(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }} />
          <Button type="button" variant="outline" aria-label={t("agents.profile.toolLimit.addTo", { list: label })} onClick={add}>{t("agents.profile.toolLimit.add")}</Button>
        </div>
      </div>
      {groups.length === 0 ? (needle ? <p className="agent-tool-empty">{t("agents.editor.noMatch")}</p> : null) : (
        <div className="agent-tool-groups">
          {groups.map((group) => {
            const title = group.key === BUILTIN_GROUP ? t("agents.profile.toolLimit.builtin") : group.key;
            const open = isOpen(group.key);
            return (
              <div key={group.key} className="agent-tool-group" data-tool-group={title}>
                <button type="button" className="agent-tool-group-head" aria-expanded={open} disabled={Boolean(needle)}
                  onClick={() => setToggled((current) => new Map(current).set(group.key, !open))}>
                  <ChevronRight aria-hidden="true" />
                  <span className="agent-tool-group-name">{title}</span>
                  <span className="agent-tool-group-count" data-testid="tool-group-count">{group.entries.length}</span>
                  {open ? null : <span className="agent-tool-group-preview">{group.entries.map((entry) => entry.label).join(", ")}</span>}
                </button>
                {open ? (
                  <ul className="agent-tool-chips">
                    {group.entries.map((entry) => (
                      <li key={entry.value} className="agent-chip agent-tool-chip" data-tool={entry.value}>
                        <span title={entry.value} data-v3-selectable-content="true">{entry.label}</span>
                        <DashboardIconCap appearance="bare" size="small" label={t("agents.profile.toolLimit.remove", { item: entry.value })} onClick={(event) => remove(entry.value, event.currentTarget)}>
                          <X className="size-3.5" aria-hidden="true" />
                        </DashboardIconCap>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
