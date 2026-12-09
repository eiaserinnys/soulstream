import { useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button, FrameLoading, Input, Popover, PopoverPopup, PopoverTrigger } from "@seosoyoung/soul-ui";

import { modelPresetReasonText } from "../../lib/model-presets";
import type { ModelPresetUnion, UnionPreset } from "./model-preset-union";
import "./agent-settings.css";

type NodeState = "on" | "warning" | "off";

export function ModelPresetPicker({ label, value, emptyLabel, union, single = false, onChange }: {
  label: string;
  value: string;
  emptyLabel: string;
  union: ModelPresetUnion;
  single?: boolean;
  onChange(presetId: string): void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const describe = usePresetDescription(union.nodeIds);
  const all = union.groups.flatMap((group) => group.presets);
  const selected = all.find((preset) => preset.id === value) ?? null;
  const needle = query.trim().toLocaleLowerCase();
  const groups = union.groups
    .map((group) => ({ ...group, presets: group.presets.filter((preset) => !needle || `${preset.id}\n${preset.label}`.toLocaleLowerCase().includes(needle)) }))
    .filter((group) => group.presets.length > 0);
  const searchLabel = t("agents.editor.search", { count: all.length });
  const searchable = union.loading || all.length > 0;
  const choose = (presetId: string) => {
    onChange(presetId);
    setOpen(false);
  };
  const missing = value && !selected && !union.loading && union.nodeIds.length > 0;
  const status = selected ? (single ? describe.reason(selected) : describe.summary(selected)) : missing ? t("agents.editor.model.missing") : null;

  return (
    <div className="agent-model-field">
      <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setQuery(""); }}>
        <PopoverTrigger render={<Button type="button" variant="outline" className="agent-model-trigger" aria-label={label} />}>
          <span className={value ? "agent-model-value" : "agent-model-value font-normal text-muted-foreground"}>{value || emptyLabel}</span>
          <ChevronsUpDown aria-hidden="true" />
        </PopoverTrigger>
        <PopoverPopup align="start" className="agent-model-popup" initialFocus={search}>
          <div className="v3-surface agent-model-panel" data-testid="model-preset-popup" onKeyDown={moveByArrow}>
            {searchable && (
              <Input ref={search} type="search" aria-label={searchLabel} placeholder={searchLabel} value={query}
                onChange={(event) => setQuery(event.target.value)} />
            )}
            <div className="agent-model-list">
              {!needle && (
                <button type="button" className="agent-model-option" data-preset-id="" aria-pressed={!value} onClick={() => choose("")}>
                  <span className="agent-model-name">{emptyLabel}</span>
                  {!value && <Check aria-hidden="true" />}
                </button>
              )}
              {groups.map((group) => (
                <div key={group.backend} role="group" aria-label={group.backend || undefined}>
                  {group.backend && <p className="agent-model-group" aria-hidden="true">{group.backend}</p>}
                  {group.presets.map((preset) => {
                    const reason = describe.reason(preset);
                    return (
                      <button key={preset.id} type="button" className="agent-model-option" data-preset-id={preset.id}
                        aria-pressed={preset.id === value} onClick={() => choose(preset.id)}>
                        <span className="agent-model-name">
                          <span>{preset.id}</span>
                          {preset.label !== preset.id && <small>{preset.label}</small>}
                          {reason && <small className="agent-model-reason">{reason}</small>}
                        </span>
                        <span className="agent-node-dots">
                          {preset.nodes.map((node) => (
                            <span key={node.nodeId} role="img" className="agent-node-dot" data-state={describe.state(node)}
                              aria-label={`${node.nodeId}: ${describe.text(node)}`} title={`${node.nodeId}: ${describe.text(node)}`} />
                          ))}
                        </span>
                        {preset.id === value && <Check aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              ))}
              {union.loading && <FrameLoading inline label={t("accounts.common.loading")} />}
              {!union.loading && groups.length === 0 && (needle || (union.failedNodeIds.length === 0 && !(single && union.nodeIds.length === 0))) && (
                <p className="agent-model-note">{union.nodeIds.length === 0 ? t("agents.assignment.noNodes") : t("agents.editor.noMatch")}</p>
              )}
            </div>
            {union.failedNodeIds.length > 0 && (
              <div className="agent-model-failure" role="alert">
                <span>{t("agents.editor.model.loadFailed", { nodes: union.failedNodeIds.join(", ") })}</span>
                <Button type="button" size="sm" variant="outline" onClick={union.retry}>{t("agents.editor.retry")}</Button>
              </div>
            )}
            {!single && union.nodeIds.length > 0 && <p className="agent-model-legend">{t("agents.editor.model.legend", { nodes: union.nodeIds.join(" · ") })}</p>}
          </div>
        </PopoverPopup>
      </Popover>
      {status && <p className="agent-model-note">{status}</p>}
    </div>
  );
}

function usePresetDescription(nodeIds: string[]) {
  const { t, i18n } = useTranslation();
  const reasonOf = (node: UnionPreset["nodes"][number]) =>
    node.preset ? modelPresetReasonText(node.preset, t, i18n.language) : null;
  const text = (node: UnionPreset["nodes"][number]) => !node.preset
    ? t("agents.editor.model.absent")
    : reasonOf(node) ?? t(node.preset.available ? "agents.editor.model.available" : "agents.editor.model.unavailable");
  const state = (node: UnionPreset["nodes"][number]): NodeState =>
    !node.preset ? "off" : node.preset.available && !reasonOf(node) ? "on" : "warning";
  const perNode = (nodes: UnionPreset["nodes"]) => nodes.map((node) => `${node.nodeId}: ${text(node)}`).join(", ");
  return {
    text,
    state,
    reason(preset: UnionPreset): string | null {
      const present = preset.nodes.filter((node) => node.preset);
      const blocked = present.filter((node) => state(node) !== "on");
      if (blocked.length === 0) return null;
      const shared = blocked.length === present.length && new Set(blocked.map(text)).size === 1;
      return shared ? text(blocked[0]!) : perNode(blocked);
    },
    summary(preset: UnionPreset): string {
      return preset.nodes.every((node) => state(node) === "on")
        ? t("agents.editor.model.allAvailable", { nodes: nodeIds.join(", ") })
        : perNode(preset.nodes);
    },
  };
}

function moveByArrow(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const targets = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input, button[data-preset-id]"));
  const index = targets.indexOf(document.activeElement as HTMLElement);
  if (index < 0) return;
  event.preventDefault();
  targets[Math.min(Math.max(index + (event.key === "ArrowDown" ? 1 : -1), 0), targets.length - 1)]!.focus();
}
