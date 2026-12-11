import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { InstallationSettings } from "../settings/installation_settings.js";

export async function pruneEventSearchIndex(
  sql: SqlClient,
  settings: Pick<InstallationSettings, "searchIndexRetentionDays">,
): Promise<number> {
  const rows = await sql<{ enqueued: number }[]>`
    SELECT prune_event_search_index_batch(${settings.searchIndexRetentionDays()}) AS enqueued`;
  return Number(rows[0]!.enqueued);
}
