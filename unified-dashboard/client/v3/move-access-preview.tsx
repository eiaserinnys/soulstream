import { FolderMessageError } from "./folder-messages";
import { useTranslation } from "react-i18next";

export type MoveSource = { kind: "card" | "session" | "board_item" | "folder" | "document"; id: string };
export type MoveAccessLoss = { userId: string; name: string; level: string };

export async function previewMove(source: MoveSource, folderId: string | null): Promise<MoveAccessLoss[]> {
  const response = await fetch("/api/access/move-preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: source.kind, ids: [source.id], folderId }),
  });
  if (!response.ok) throw new FolderMessageError(response.status === 403 ? "folders.errors.denied" : "folders.errors.saveFailed", { status: response.status });
  const result = await response.json() as { people: MoveAccessLoss[] };
  return result.people;
}

export function MoveAccessLossList({ people }: { people: MoveAccessLoss[] }) {
  const { t } = useTranslation();
  if (!people.length) return null;
  return <div role="status" className="dialog-selection-context" data-v3-selectable-content="true">
    <p>{t("folders.move.accessLoss")}</p>
    <ul>{people.map(person => <li key={person.userId} className="break-words">{person.name} ({person.level})</li>)}</ul>
  </div>;
}
