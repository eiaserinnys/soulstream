import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { formatAppDateTime } from '../i18n/appI18n';
import { useTokens, type DesignTokens } from '../theme';
import { useUsageWidgetBridgeDiagnostics } from './usageWidgetBridge';

export function UsageWidgetBridgeDiagnosticsRow() {
  const { t: translate } = useTranslation('app-settings', { keyPrefix: 'widgetBridge' });
  const { t: translateError } = useTranslation('app-sessions', { keyPrefix: 'widgetBridge' });
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const diagnostics = useUsageWidgetBridgeDiagnostics();
  const nativeStatus = diagnostics.hydrated
    ? translate(diagnostics.nativeModuleAvailable ? 'available' : 'unavailable')
    : translate('checking');
  const syncTime = diagnostics.lastSyncAt ? new Date(diagnostics.lastSyncAt) : null;
  const lastSync = syncTime && Number.isFinite(syncTime.getTime())
    ? formatAppDateTime(syncTime)
    : diagnostics.lastSyncAt ?? translate('none');

  return (
    <>
      <Text testID="settings-widget-bridge-title" style={styles.label}>{translate('title')}</Text>
      <View testID="settings-widget-bridge" style={styles.row}>
        <Text style={styles.text}>{translate('nativeModule', { status: nativeStatus })}</Text>
        <Text style={styles.text}>
          {translate('serverUrl', { status: translate(diagnostics.serverURLRecorded ? 'recorded' : 'none') })}
        </Text>
        <Text style={styles.text}>
          {translate('authToken', { status: translate(diagnostics.authTokenRecorded ? 'recorded' : 'none') })}
        </Text>
        <Text style={styles.text}>
          {translate('lastSync', { time: lastSync })}
        </Text>
        {diagnostics.error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {diagnostics.errorKey ? translateError(diagnostics.errorKey) : diagnostics.error}
          </Text>
        ) : null}
      </View>
    </>
  );
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    label: {
      ...t.foundation.typography.section,
      color: t.colors.textSecondary,
      marginTop: t.spacing.lg,
      marginBottom: t.spacing.sm,
    },
    row: {
      gap: t.spacing.xs,
      marginBottom: t.spacing.xl,
      paddingHorizontal: t.spacing.sm,
    },
    text: {
      ...t.foundation.typography.body,
      color: t.colors.textSecondary,
    },
    error: {
      ...t.foundation.typography.body,
      color: t.colors.errorText,
      marginTop: t.spacing.xs,
    },
  });
}
