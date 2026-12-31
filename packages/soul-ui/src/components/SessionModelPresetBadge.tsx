import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";

import { cn } from "../lib/cn";
import type { SessionSummary } from "../shared/session-types";
import { fetchNodeModelPresets } from "../shared/model-presets";
import { Badge } from "./ui/badge";

export function SessionModelPresetBadge({
  className,
  session,
}: {
  className?: string;
  session: Pick<SessionSummary, "modelPreset" | "nodeId" | "modelLabel"> | null | undefined;
}) {
  const { t } = useTranslation();
  const nodeId = session?.nodeId?.trim() ?? "";
  const presetId = session?.modelPreset?.trim() ?? "";
  const sessionLabel = session?.modelLabel?.trim() ?? "";
  const [fetchedLabel, setLabel] = useState<string | null>(null);

  useEffect(() => {
    setLabel(null);
    if (sessionLabel || !nodeId || !presetId) return;

    let active = true;
    const controller = new AbortController();
    void fetchNodeModelPresets(nodeId, t, globalThis.fetch, controller.signal)
      .then((presets) => {
        if (!active) return;
        const nextLabel = presets
          .find((preset) => preset.id === presetId)
          ?.label.trim();
        setLabel(nextLabel || null);
      })
      .catch(() => {
        if (active) setLabel(null);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [nodeId, presetId, sessionLabel, t]);

  const label = sessionLabel || fetchedLabel;
  if (!label) return null;

  return (
    <Badge
      data-testid="session-model-preset"
      variant="outline"
      size="sm"
      className={cn("max-w-32 text-muted-foreground", className)}
      title={label}
      aria-label={t("ui.session.selectedModel", { label })}
    >
      <span className="truncate">{label}</span>
    </Badge>
  );
}
