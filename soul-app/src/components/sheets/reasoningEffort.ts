import { defaultEffortForPreset, effortOptionsForPreset, reasoningEffortLabel, type EffortPreset } from '../../../../packages/soul-ui/src/lib/reasoning-effort';
import { translate } from '../../i18n/appI18n';

export function effortRowValue(
  preset: EffortPreset | null | undefined,
  selected: string | null | undefined,
): string {
  const effective = selected ?? defaultEffortForPreset(preset);
  return effective ? reasoningEffortLabel(effective) : translate('app-sessions:selection.autoBackendDefault');
}

export interface EffortActionSheet {
  options: string[];
  cancelButtonIndex: number;
  title: string;
}

/** Index 0 is the auto sentinel, mirroring the node/agent/model pickers. */
export function buildEffortActionSheet(
  preset: EffortPreset | null | undefined,
): EffortActionSheet {
  const options = [translate('app-sessions:selection.auto'), ...effortOptionsForPreset(preset).map(reasoningEffortLabel)];
  return {
    options: [...options, translate('ui:common.cancel')],
    cancelButtonIndex: options.length,
    title: 'Reasoning effort',
  };
}

export function resolveEffortActionSheetSelection(
  preset: EffortPreset | null | undefined,
  index: number,
): string | null | undefined {
  if (index === 0) return null;
  const efforts = effortOptionsForPreset(preset);
  const picked = efforts[index - 1];
  return picked ?? undefined;
}
