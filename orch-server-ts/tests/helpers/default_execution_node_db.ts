export type SettingRow = { value: unknown; version: number };

export function defaultExecutionNodeDb(row?: SettingRow) {
  const state: { row?: SettingRow } = row ? { row } : {};
  const sql = Object.assign(async (strings: TemplateStringsArray, ...args: unknown[]) => {
    const query = strings.join("?");
    if (query.includes("SELECT value, version")) return state.row ? [{ ...state.row }] : [];
    if (query.includes("INSERT")) {
      if (state.row) return [];
      state.row = { value: args[1], version: 1 };
      return [{ ...state.row }];
    }
    if (query.includes("UPDATE")) {
      if (!state.row || state.row.version !== args[3]) return [];
      state.row = { value: args[0], version: state.row.version + 1 };
      return [{ ...state.row }];
    }
    throw new Error(query);
  }, { json: (value: unknown) => value });
  return { state, sql: sql as never };
}
