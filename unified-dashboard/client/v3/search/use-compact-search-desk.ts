import { useEffect, useState } from "react";

export const COMPACT_SEARCH_DESK_QUERY = "(max-width: 768px)";

export function useCompactSearchDesk(): boolean {
  const [compact, setCompact] = useState(
    () => typeof window.matchMedia === "function"
      && window.matchMedia(COMPACT_SEARCH_DESK_QUERY).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(COMPACT_SEARCH_DESK_QUERY);
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return compact;
}
