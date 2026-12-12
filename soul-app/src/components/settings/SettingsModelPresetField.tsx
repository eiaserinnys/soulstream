import { useTranslation } from 'react-i18next';
import { ActionSheetIOS, Text, View } from 'react-native';

import type { ApiClient } from '../../api/client';
import type { ModelPresetAvailability } from '../../../../packages/soul-ui/src/lib/model-preset-availability';
import { translate as appTranslate } from '../../i18n/appI18n';
import { useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import {
  buildModelPresetActionSheet,
  formatModelPresetLabel,
  resolveModelPresetActionSheetSelection,
} from '../sheets/newSessionSelection';
import { SettingsNotice, useSettingsFormStyles } from './SettingsFormParts';

/** The presets the settings screens offer: those of the default execution node, as on the web. */
export async function loadDefaultNodeModelPresets(api: ApiClient): Promise<ModelPresetAvailability[]> {
  const nodeId = (await api.listPersistentSessions()).create_defaults?.node_id;
  if (!nodeId) throw new Error(appTranslate('jobs:defaults.missingDefaultNode'));
  return (await api.listModelPresets(nodeId)).model_presets;
}

/** A required model choice: the native preset sheet without its automatic row. */
export function SettingsModelPresetField({ label, value, presets, disabled, onSelect }: {
  label: string;
  value: string;
  presets: ModelPresetAvailability[];
  disabled: boolean;
  onSelect(value: string): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const preset = presets.find(item => item.id === value);
  const text = preset ? formatModelPresetLabel(preset, false) : value || translate('accounts:models.unspecified');
  const warning = value && !preset ? translate('accounts:models.missingOnNode')
    : preset && !preset.available ? translate('accounts:models.unavailable')
      : !presets.some(item => item.available) ? translate('accounts:models.none') : null;
  const pick = () => {
    const sheet = buildModelPresetActionSheet(presets, { automatic: false });
    ActionSheetIOS.showActionSheetWithOptions(sheet, index => {
      const picked = resolveModelPresetActionSheetSelection(index, presets, sheet.cancelButtonIndex, { automatic: false });
      if (!picked.cancelled && picked.modelPresetId) onSelect(picked.modelPresetId);
    });
  };
  return <View style={{ gap: t.spacing.xs }}>
    <GlassButton borderRadius={t.radius.floor} disabled={disabled} accessibilityLabel={`${label}: ${text}`} onPress={pick}>
      <Text style={[styles.body, preset?.reason === 'quota_exhausted' && { color: t.colors.errorText }]}>{text}</Text>
    </GlassButton>
    {warning ? <Text accessibilityRole="alert" style={styles.errorHelp}>{warning}</Text> : null}
    {preset?.usage_warning ? <SettingsNotice text={translate('accounts:quota.delayed')}/> : null}
  </View>;
}
