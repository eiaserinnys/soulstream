import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTokens } from '../../theme';
import { formatModelPresetDetail } from './newSessionSelection';
import type { UseNewSessionSelectionResult } from './useNewSessionSelection';

/** Keep the automatic prefix in the surrounding text color; only the model name is red and its reason follows uncolored. */
export function SelectedModelPresetName({ selection }: {
  selection: Pick<UseNewSessionSelectionResult,
    'effectiveModelPreset' | 'selectedModelPresetId' | 'selectedModelPresetName'>;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const preset = selection.effectiveModelPreset;
  if (preset?.reason !== 'quota_exhausted') return <>{selection.selectedModelPresetName}</>;
  const automatic = selection.selectedModelPresetId === null;
  const [before, after] = automatic
    ? translate('app-sessions:selection.autoNamed', { name: '\u0000' }).split('\u0000')
    : ['', ''];
  return <>{before}<Text style={{ color: t.colors.errorText }}>{preset.label}</Text>{after}{formatModelPresetDetail(preset, false, automatic)}</>;
}
