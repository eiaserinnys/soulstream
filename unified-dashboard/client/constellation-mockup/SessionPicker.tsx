import { useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { DashboardIconCap, Popover, PopoverPopup, PopoverTrigger } from "@seosoyoung/soul-ui";
import { PersistentSessionChoiceRow } from "../v3/PersistentSessionEntry";
import { names, nodes } from "./data";

export function SessionPicker({ pas, choose }: { pas: number; choose(i: number): void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<DashboardIconCap appearance="bare" label="PAS 선택" aria-pressed={open} />}>
        <ArrowLeftRight />
      </PopoverTrigger>
      <PopoverPopup align="end" className="v3-popup-chrome sessionPicker"
        initialFocus={() => document.querySelector<HTMLElement>(".sessionPicker [aria-current=true]")}>
        <div className="v3-surface">
          {names.map((name, i) => (
            <PersistentSessionChoiceRow
              key={name}
              selected={pas === i}
              session={{
                session_id: "pas-" + i,
                node_id: nodes[i],
                folder_id: null,
                persistent: true,
                settings: {
                  default_model: { model_preset: null, reasoning_effort: null },
                  fallback_models: [],
                  show_generation_separator: false,
                  show_character: false,
                  show_jev_candidates: false,
                  animate_character: false,
                  turn_usage_mode: "hidden",
                  show_turn_usage: false,
                },
                runtime: { current_model: { model: null, model_preset: null, reasoning_effort: null }, pending: null },
                display_name: name,
                agent_name: ["Aria", "Lumi", "Nova"][i],
                agent_id: ["aria", "lumi", "nova"][i],
              }}
              onSelect={() => {
                choose(i);
                setOpen(false);
              }}
            />
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
