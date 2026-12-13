import { ConstellationIndexView } from "./ConstellationIndexView";
import { useConstellationIndexData } from "./use-constellation-index-data";

export function ConstellationIndexPage() {
  const data = useConstellationIndexData();
  return <ConstellationIndexView {...data} />;
}
