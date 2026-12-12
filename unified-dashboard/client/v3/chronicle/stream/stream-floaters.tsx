import { useTranslation } from "react-i18next";

export function StreamSeam({ remaining, status, onLoad }: { remaining: number; status: "idle" | "loading" | "error"; onLoad(): void }) {
  const { t } = useTranslation();
  return <div className="v3-card-stream-seam" data-stream-seam={status}>
    <span className="v3-card-stream-seam-label">{t("cards.chronicleStreamPrevious", { count: remaining })}</span>
    {status === "loading" ? <span className="v3-card-stream-seam-status">{t("cards.chronicleStreamLoading")}</span>
      : status === "error" ? <>
        <span className="v3-card-stream-seam-status">{t("cards.chronicleStreamLoadFailed")}</span>
        <button type="button" className="v3-card-stream-seam-action" onClick={onLoad}>{t("cards.chronicleStreamRetry")}</button>
      </>
      : <button type="button" className="v3-card-stream-seam-action" onClick={onLoad}>{t("cards.chronicleStreamLoad")}</button>}
  </div>;
}

export function StreamFloaters({ latest, newReports, collapsible, onLatest, onCollapseAll }: {
  latest: boolean;
  newReports: number;
  collapsible: boolean;
  onLatest(): void;
  onCollapseAll(): void;
}) {
  const { t } = useTranslation();
  if (!latest && newReports === 0 && !collapsible) return null;
  return <div className="v3-card-stream-floaters" data-stream-floaters>
    {newReports > 0
      ? <button type="button" className="v3-card-stream-chip" data-stream-new-reports onClick={onLatest}>{t("cards.chronicleStreamNewReports", { count: newReports })}</button>
      : latest ? <button type="button" className="v3-card-stream-chip" data-stream-latest onClick={onLatest}>{t("cards.chronicleStreamLatest")}</button> : null}
    {collapsible ? <button type="button" className="v3-card-stream-chip" data-stream-collapse-all aria-expanded="true" onClick={onCollapseAll}>{t("cards.chronicleStreamCollapseAll")}</button> : null}
  </div>;
}
