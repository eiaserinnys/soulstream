export function classifyMigrationSql(sql: string): { additive: boolean; offending: string | null };
export function onlineOperations(sql: string): Array<{ statement: string; index?: string; table?: string; column?: string }> | null;
