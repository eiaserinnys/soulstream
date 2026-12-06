export const legacyV1Ledger: Array<{ ordinal: number; migration_id: string; checksum: string }>;
export function seedLegacyV1Ledger(sql: import("postgres").Sql, releaseId?: string): Promise<void>;
