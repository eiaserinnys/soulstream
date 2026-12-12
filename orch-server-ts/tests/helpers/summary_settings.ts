import {
  type SummarySettingsReader,
  type SummarySettingsValue,
} from "../../src/settings/summary_settings.js";

/** The operating order the first-run seed produces for the production config. */
export const OPERATING_SUMMARY_SETTINGS: SummarySettingsValue = {
  turn: { enabled: true, model_presets: ["claude-tango", "gemini-4-november", "codex-5.6-oscar"] },
  session: { enabled: true, model_presets: ["claude-tango", "codex-5.6-romeo"] },
};

export function summarySettingsReader(
  value: SummarySettingsValue = { turn: { enabled: false, model_presets: [] }, session: { enabled: false, model_presets: [] } },
): SummarySettingsReader & { set(next: SummarySettingsValue): void } {
  let current = value;
  return { current: () => current, set: (next) => { current = next; } };
}
