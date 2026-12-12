import { afterEach, describe, expect, it, vi } from "vitest";

import { useCardStore } from "./card-store";
import type { CardDetail, CardRow } from "./card-types";

const row = (id: string, version: number, title = id) => ({
  id, version, title, folderId: "folder", status: "running", brief: "kept brief", request: "request",
}) as CardRow;
const detail = (card: CardRow) => ({ card, reports: [], questions: [], sessions: [] }) as CardDetail;
const summary = (card: CardRow) => {
  const { brief: _brief, ...rest } = card;
  return rest as unknown as Record<string, unknown>;
};
const updated = (card: CardRow, extra: Record<string, unknown> = {}) => ({
  type: "card_updated" as const,
  cardId: card.id,
  folderId: card.folderId,
  version: card.version,
  actorKind: "user" as const,
  changeScopes: ["summary", "detail"] as const,
  card: summary(card),
  ...extra,
});

const originalLoadCard = useCardStore.getState().loadCard;
function spyLoadCard() {
  const loadCard = vi.fn(async (id: string) => useCardStore.getState().details[id]);
  useCardStore.setState({ loadCard });
  return loadCard;
}

afterEach(() => {
  useCardStore.getState().reset();
  useCardStore.setState({ loadCard: originalLoadCard });
});

describe("card_updated delta", () => {
  it("patches a card that is not open without loading it", async () => {
    useCardStore.getState().putCards([row("a", 1)]);
    useCardStore.setState({ details: { a: detail(useCardStore.getState().byId.a) } });
    const loadCard = spyLoadCard();

    await useCardStore.getState().handleCardUpdated(updated(row("a", 2, "renamed")));

    expect(loadCard).not.toHaveBeenCalled();
    expect(useCardStore.getState().byId.a).toMatchObject({ title: "renamed", version: 2, brief: "kept brief" });
  });

  it("reloads an open detail only for a newer version or activity the user did not write", async () => {
    useCardStore.getState().putCards([row("a", 2)]);
    useCardStore.setState({ details: { a: detail(useCardStore.getState().byId.a) } });
    const loadCard = spyLoadCard();
    const close = useCardStore.getState().watchCard("a");

    await useCardStore.getState().handleCardUpdated(updated(row("a", 2)));
    expect(loadCard).toHaveBeenCalledTimes(0);

    await useCardStore.getState().handleCardUpdated(updated(row("a", 2), { actorKind: "agent" }));
    expect(loadCard).toHaveBeenCalledTimes(1);

    await useCardStore.getState().handleCardUpdated(updated(row("a", 3, "next")));
    expect(loadCard).toHaveBeenCalledTimes(2);
    expect(useCardStore.getState().details.a.card).toMatchObject({ title: "next", brief: "kept brief" });
    close();
  });

  it("drops a card removed from the scope without loading it", async () => {
    useCardStore.getState().putCards([row("a", 1), row("b", 1)]);
    useCardStore.setState({ folderIds: { folder: ["a", "b"] } });
    const loadCard = spyLoadCard();

    await useCardStore.getState().handleCardUpdated({
      cardId: "a", folderId: "folder", version: 2,
      changeScopes: ["deleted"], removedFromScope: true,
    });

    expect(loadCard).not.toHaveBeenCalled();
    expect(useCardStore.getState().byId.a).toBeUndefined();
    expect(useCardStore.getState().folderIds.folder).toEqual(["b"]);
  });
});
