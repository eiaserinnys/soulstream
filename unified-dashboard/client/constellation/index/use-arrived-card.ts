import { useEffect, useState } from "react";

export function useArrivedCard(cardId: string | null) {
  const [ready, setReady] = useState(false);
  const [arrived, setArrived] = useState<string | null>(null);
  const cardReady = !ready || cardId === arrived;

  useEffect(() => {
    if (cardId !== arrived) setArrived(null);
    if (!cardId || cardReady) return;
    const timeout = window.setTimeout(() => setArrived(cardId), 2000);
    return () => window.clearTimeout(timeout);
  }, [cardId, cardReady, arrived]);

  return { cardReady, setReady, setArrived };
}
