import { useTranslation } from 'react-i18next';
import { translate } from '../../i18n/appI18n';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { ServerType } from '../../store/settingsStore';
import { useTokens, type DesignTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import { SettingsDivider, SettingsSection } from './SettingsSection';
import { SettingsSegmentedControl } from './SettingsSegmentedControl';

const SERVER_OPTIONS = [
  { value: 'soul-server', get label() { return translate('app-settings:connectionSettingsSection.soulServer'); } },
  { value: 'orchestrator', get label() { return translate('app-settings:connectionSettingsSection.orchestrator'); } },
] as const;

export function ConnectionSettingsSection({
  flattened,
  url,
  serverType,
  testing,
  result,
  onUrlChange,
  onServerTypeChange,
  onTest,
  onSave,
  savedUrl, savedType, saved, hideSave, runtimeMode = null,
}: {
  flattened: boolean;
  url: string;
  serverType: ServerType;
  testing: boolean;
  result: { ok: boolean; msg: string } | null;
  onUrlChange(value: string): void;
  onServerTypeChange(value: ServerType): void;
  onTest(): void;
  onSave(): void;
  runtimeMode?: 'single' | 'orchestrator' | null;
  savedUrl?: string; savedType?: ServerType; saved?: boolean; hideSave?: boolean;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const [focused, setFocused] = useState(false);
  const styles = useMemo(() => makeStyles(t), [t]);

  return (
    <SettingsSection id="connection" title={translate('accounts:common.connect')} flattened={flattened}>
      {savedUrl !== undefined ? <View style={styles.block}><Text style={styles.rowLabel}>{translate('app-settings:connectionSettingsSection.currentConnection')}</Text><Text style={styles.savedValue}>{savedUrl || translate('app-settings:connectionSettingsSection.noSavedConnection')}</Text><Text style={styles.savedValue}>{translate('app-settings:connectionSettingsSection.savedType')} {SERVER_OPTIONS.find(option => option.value === savedType)?.label ?? translate('admin:stats.unknownCost')}</Text><Text style={styles.savedValue}>{translate('app-settings:connectionSettingsSection.detectedServerMode')} {runtimeMode === 'orchestrator' ? translate('app-settings:connectionSettingsSection.orchestrator') : runtimeMode === 'single' ? translate('app-settings:connectionSettingsSection.singleServer') : translate('admin:stats.unknownCost')}</Text>{saved ? <Text style={[styles.savedValue, styles.ok]}>{translate('app-settings:connectionSettingsSection.connectionSavedOnThisDevice')}</Text> : null}</View> : null}
      <View style={styles.block}>
        <Text style={styles.rowLabel}>{translate('app-settings:connectionSettingsSection.serverUrl')}</Text>
        <TextInput
          testID="settings-server-input"
          accessibilityLabel={translate('app-settings:connectionSettingsSection.serverUrl')}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          style={[styles.input, focused && { borderColor: t.colors.accent, backgroundColor: t.colors.accentTint }]}
          value={url}
          onChangeText={onUrlChange}
          placeholder="http://192.168.0.1:8080"
          placeholderTextColor={t.colors.textPlaceholder}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
        />
        {savedUrl !== undefined && url.trim() !== savedUrl ? <Text style={styles.rowLabel}>{translate('app-settings:connectionSettingsSection.savingSignsYouOutSignInAgain')}</Text> : null}
      </View>
      <SettingsDivider />
      <View style={styles.block}>
        <Text style={styles.rowLabel}>{translate('app-settings:connectionSettingsSection.serverType')}</Text>
        <Text style={styles.rowLabel}>{translate('app-settings:connectionSettingsSection.serverTypeIsALabelForThe')}</Text>
        <SettingsSegmentedControl
          id="server"
          value={serverType}
          options={SERVER_OPTIONS}
          onChange={onServerTypeChange}
        />
      </View>
      <SettingsDivider />
      <View style={styles.block}>
        {result ? (
          <View style={styles.resultRow}>
            <Text style={[styles.resultIcon, result.ok ? styles.ok : styles.fail]}>
              {result.ok ? '✓' : '!'}
            </Text>
            <Text
              accessibilityRole={result.ok ? 'text' : 'alert'}
              style={[styles.result, result.ok ? styles.ok : styles.fail]}
            >
              {result.msg}
            </Text>
          </View>
        ) : null}
        <View style={styles.actionRow}>
          <GlassButton
            testID="settings-test-connection"
            surfaceTestID="settings-test-connection-surface"
            accessibilityLabel={translate('accounts:git.checkConnection')}
            tone="link"
            style={styles.action}
            contentStyle={styles.secondaryButtonContent}
            onPress={onTest}
            disabled={!url.trim()} busy={testing}
          >
            {({ contentColor }) => (testing ? (
              <ActivityIndicator size="small" color={contentColor} />
            ) : (
              <Text style={[styles.secondaryText, { color: contentColor }]}>{translate('accounts:git.checkConnection')}</Text>
            ))}
          </GlassButton>
          {!hideSave ? <GlassButton
            variant="primary"
            testID="settings-save"
            surfaceTestID="settings-save-surface"
            accessibilityLabel={translate('app-settings:connectionSettingsSection.saveConnection')}
            style={styles.action}
            onPress={onSave}
            disabled={!url.trim()}
          >
            {({ contentColor }) => (<Text style={[styles.primaryText, { color: contentColor }]}>{translate('app-settings:connectionSettingsSection.saveConnection')}</Text>)}
          </GlassButton> : null}
        </View>
      </View>
    </SettingsSection>
  );
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    block: { padding: t.cardLayout.padding, gap: t.spacing.md },
    rowLabel: {
      ...t.foundation.typography.body,
      color: t.colors.textSecondary,
    },
    input: {
      ...t.foundation.typography.body,
      color: t.colors.textPrimary,
      minHeight: t.foundation.minHeight.field,
      paddingHorizontal: t.spacing.md,
      paddingVertical: t.spacing.md,
      borderRadius: t.radius.floor,
      backgroundColor: t.colors.surfaceMuted,
      borderWidth: 1,
      borderColor: t.colors.border,
    },
    resultRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: t.spacing.sm,
    },
    resultIcon: { ...t.foundation.typography.body, fontWeight: '800' },
    result: { ...t.foundation.typography.body, flex: 1 },
    savedValue: { ...t.foundation.typography.body, color: t.colors.textPrimary },
    ok: { color: t.colors.successText },
    fail: { color: t.colors.errorText },
    actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.sm },
    action: { flex: 1, minWidth: 140 },
    secondaryButtonContent: { minHeight: t.foundation.minHeight.secondary },
    secondaryText: {
      ...t.foundation.typography.body,
      fontWeight: '600',
    },
    primaryText: {
      ...t.foundation.typography.body,
      color: t.colors.accentText,
      fontWeight: '700',
    },
  });
}
