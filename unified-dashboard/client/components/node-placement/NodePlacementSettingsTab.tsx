import { DefaultExecutionNodeSection } from "./DefaultExecutionNodeSection";
import { SessionIsolationSection } from "./SessionIsolationSection";

export function NodePlacementSettingsTab({ request = fetch }: { request?: typeof fetch }) {
  return <div className="space-y-8" data-testid="node-placement-tab">
    <DefaultExecutionNodeSection request={request} />
    <SessionIsolationSection request={request} />
  </div>;
}
