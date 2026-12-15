import { LiquidLensEnabled } from "@seosoyoung/soul-ui";
import { ConstellationIndexView } from "./ConstellationIndexView";
import { useConstellationIndexData } from "./use-constellation-index-data";

export function ConstellationIndexPage() {
  const data = useConstellationIndexData();
  return (
    <LiquidLensEnabled.Provider value={false}>
      <ConstellationIndexView {...data} />
    </LiquidLensEnabled.Provider>
  );
}
