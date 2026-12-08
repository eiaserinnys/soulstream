import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, FrameLoading, FrameNotice } from "@seosoyoung/soul-ui";

import { useExecNode } from "../lib/skill-guides";
import { ExecNodeSelect, useConnectedNodeIds } from "./config/ExecNodeSelect";
import { ContextBundleEditor, fetchBundles, type ContextBundle } from "./ContextBundleEditor";
import { ProfileOverviewMatrix } from "./guides/ProfileOverviewMatrix";

export function ContextBundleSettingsTab({ request = fetch }: { request?: typeof fetch }) {
  const { t } = useTranslation();
  const [bundles, setBundles] = useState<ContextBundle[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [overview, setOverview] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useExecNode();
  const connectedNodeIds = useConnectedNodeIds();
  const overviewToggle = useRef<HTMLButtonElement>(null);
  const retried = useRef(false);

  const refreshBundles = async () => setBundles(await fetchBundles(request, t));
  const load = () => {
    setFailed(false);
    void refreshBundles().catch(() => setFailed(true));
  };

  useEffect(load, []);
  // 대화상자는 눌린 단추가 사라지면 다음 프레임에 초점을 창으로 되돌린다. 그 뒤에 첫 동작으로 옮긴다.
  useEffect(() => {
    if (bundles && retried.current) requestAnimationFrame(() => overviewToggle.current?.focus());
  }, [bundles]);
  useEffect(() => {
    if (!selectedNodeId || !connectedNodeIds.includes(selectedNodeId)) setSelectedNodeId(connectedNodeIds[0] ?? "");
  }, [connectedNodeIds, selectedNodeId, setSelectedNodeId]);

  if (failed) {
    return (
      <FrameNotice>
        <div className="flex flex-col items-center gap-3">
          <p role="alert" className="text-sm text-destructive-foreground">{t("agents.bundle.loadError")}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => { retried.current = true; load(); }}>{t("agents.retry")}</Button>
        </div>
      </FrameNotice>
    );
  }
  if (!bundles) return <FrameLoading label={t("agents.bundle.loading")} />;

  return (
    <div data-testid="context-bundle-settings" className="sm:flex sm:min-h-0 sm:flex-1 sm:flex-col">
      <div className="mb-2 grid grid-cols-2 items-end gap-2 sm:grid-cols-[13rem_minmax(0,1fr)] sm:gap-0">
        {overview ? <ExecNodeSelect value={selectedNodeId} nodeIds={connectedNodeIds} onChange={setSelectedNodeId} /> : <span />}
        <div className="flex justify-end">
          <Button ref={overviewToggle} type="button" size="sm" variant="outline" onClick={() => setOverview(!overview)}>
            {overview ? t("agents.bundle.backToEdit") : t("agents.profile.overview")}
          </Button>
        </div>
      </div>
      {/* 한눈에를 보는 동안에도 편집기는 남겨 둔다. 저장하지 않은 번들 초안이 지워지지 않는다. */}
      <ContextBundleEditor hidden={overview} request={request} bundles={bundles} onBundlesChanged={refreshBundles} />
      {overview && (!selectedNodeId
        ? <FrameNotice>{t("agents.assignment.noNodes")}</FrameNotice>
        : <ProfileOverviewMatrix nodeId={selectedNodeId} request={request} />)}
    </div>
  );
}
