import { DefaultExecutionNodeSection } from "./DefaultExecutionNodeSection";
import { SessionIsolationSection } from "./SessionIsolationSection";

export function NodePlacementSettingsTab({ request = fetch, readOnly = false }: { request?: typeof fetch; readOnly?: boolean }) {
  return <div className="space-y-8" data-testid="node-placement-tab">
    <DefaultExecutionNodeSection request={request} readOnly={readOnly} />
    <SessionIsolationSection request={request} readOnly={readOnly} />
  </div>;
}
