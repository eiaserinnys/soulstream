import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { DashboardIconCap } from "@seosoyoung/soul-ui";
import { Trash2 } from "lucide-react";
import { LabeledInput, SectionHeading } from "./AgentAtomContextFields";

export interface AgentProfileAlias {
  id: string;
  default_preset: string;
}

export function AgentProfileAliasFields({ value, onChange }: {
  value: AgentProfileAlias[];
  onChange(next: AgentProfileAlias[]): void;
}) {
  const { t } = useTranslation();
  const rows = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLDivElement>(null);
  const rowToFocus = useRef<number | null>(null);

  useLayoutEffect(() => {
    const index = rowToFocus.current;
    if (index === null) return;
    rowToFocus.current = null;
    const inputs = rows.current!.querySelectorAll<HTMLInputElement>("input[data-alias-id]");
    (inputs[Math.min(index, inputs.length - 1)] ?? add.current!.querySelector("button")!).focus();
  }, [value.length]);

  const update = (index: number, next: AgentProfileAlias) => onChange(value.map((current, row) => row === index ? next : current));

  return (
    <section>
      <div ref={add}>
        <SectionHeading
          title={t("agents.profile.aliases")}
          actionLabel={t("agents.profile.addAlias")}
          onAction={() => onChange([...value, { id: "", default_preset: "" }])}
        />
      </div>
      <div ref={rows} className="space-y-2">
        {value.map((alias, index) => (
          <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2">
            <LabeledInput label={t("agents.profile.aliasId")} value={alias.id} data-alias-id="" onChange={(id) => update(index, { ...alias, id })} />
            <LabeledInput label={t("agents.profile.aliasPreset")} value={alias.default_preset} placeholder={t("agents.profile.inheritPreset")} onChange={(default_preset) => update(index, { ...alias, default_preset })} />
            <div className="flex h-9 items-center self-end sm:h-8">
              <DashboardIconCap size="small" label={t("agents.profile.removeAlias", { number: index + 1 })} onClick={() => {
                rowToFocus.current = index;
                onChange(value.filter((_, row) => row !== index));
              }}>
                <Trash2 className="size-4" aria-hidden="true" />
              </DashboardIconCap>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
