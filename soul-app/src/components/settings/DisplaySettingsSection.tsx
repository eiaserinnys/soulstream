import { useTranslation } from 'react-i18next';
import { getAppLanguage, saveAccountLanguage, translate } from '../../i18n/appI18n';
import { supportedLanguages, type Language } from '../../../../packages/i18n/src/app';
import { createApiClient } from '../../api/client';
import { captureAuthScope, isAuthScopeCurrent } from '../../lib/auth-scope';
import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type ImageSourcePropType,
} from 'react-native';
import { useSettingsStore } from '../../store/settingsStore';
import type { Appearance } from '../../../../packages/soul-ui/src/lib/user-preferences-envelope';
import type { WallpaperMode, WallpaperSettings } from '../../../../packages/soul-ui/src/lib/wallpaper-settings';
import { decodeAuthJwt } from '../../auth/jwt-payload';
import { useAuthStore } from '../../store/authStore';
import { useDeviceType, useTokens, type DesignTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import { SettingsDivider, SettingsSection } from './SettingsSection';
import { SettingsSegmentedControl } from './SettingsSegmentedControl';
import { SettingsPhoto } from './SettingsPhoto';
import { SettingsToggleRow } from './SettingsFormParts';
import { useSettingsWorkspace } from './SettingsWorkspaceContext';

const APPEARANCE_OPTIONS = [
  { value: 'system', get label() { return translate('app-settings:display.system'); } },
  { value: 'light', get label() { return translate('app-settings:display.light'); } },
  { value: 'dark', get label() { return translate('app-settings:display.dark'); } },
] as const;
const LANGUAGE_OPTIONS = supportedLanguages.map(({ code, name }) => ({ value: code, label: name }));

const WALLPAPER_OPTIONS: readonly {
  value: WallpaperMode;
  label: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
}[] = [
  { value: 'bokeh', get label() { return translate('settings:bokeh'); }, icon: 'sparkles-outline' },
  { value: 'metal', get label() { return translate('settings:metal'); }, icon: 'layers-outline' },
  { value: 'photo', get label() { return translate('app-settings:display.photo'); }, icon: 'image-outline' },
  { value: 'plain', get label() { return translate('settings:plain'); }, icon: 'color-fill-outline' },
];

export function DisplaySettingsSection({
  flattened,
  appearance,
  wallpaper,
  wallpaperPreviewSource,
  savingBackground,
  status,
  onAppearanceChange,
  onWallpaperModeChange,
  onPickBackground,
  onResetBackground,
  onPreviewLanguageChange,
}: {
  flattened: boolean;
  appearance: Appearance;
  wallpaper: WallpaperSettings;
  wallpaperPreviewSource: ImageSourcePropType | null;
  savingBackground: boolean;
  status?: string | null;
  onAppearanceChange(value: Appearance): void;
  onWallpaperModeChange(value: WallpaperMode): void;
  onPickBackground(): void;
  onResetBackground(): void;
  onPreviewLanguageChange?(language: Language): void;
}) {
  const { t: text } = useTranslation();
  const t = useTokens();
  const sourceIdentity = JSON.stringify(wallpaperPreviewSource);
  const [failedSource, setFailedSource] = useState<string | null>(null);
  useEffect(() => setFailedSource(null), [sourceIdentity]);
  const photoFailed = failedSource === sourceIdentity;
  useEffect(() => { if (photoFailed) AccessibilityInfo.announceForAccessibility(text('app-settings:display.couldntLoadYourPhotoShowingASample')); }, [photoFailed, text]);
  const onPhotoFailure = useCallback((failed: boolean) => { if (failed) setFailedSource(sourceIdentity); }, [sourceIdentity]);
  const deviceWide = useDeviceType() !== 'phone';
  const workspace = useSettingsWorkspace();
  const wide = workspace ? workspace.wide && !workspace.columns : deviceWide;
  const styles = useMemo(() => makeStyles(t), [t]);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const jwt = useAuthStore((state) => state.jwt);
  const email = decodeAuthJwt(jwt)?.email;
  const openOnStart = useSettingsStore((state) => state.getPersistentSessionDevicePreference(serverUrl, email).openOnStart);
  const setOpenOnStart = useSettingsStore((state) => state.setPersistentSessionOpenOnStart);
  const savingLanguage = useRef(false);

  async function selectLanguage(language: Language) {
    if (language === getAppLanguage() || savingLanguage.current) return;
    if (onPreviewLanguageChange) {
      onPreviewLanguageChange(language);
      return;
    }
    const scope = captureAuthScope();
    if (!scope.serverUrl) return;
    savingLanguage.current = true;
    try {
      await saveAccountLanguage(language, async () => {
        await createApiClient(scope.serverUrl, { authScope: scope }).putUserLanguage(language);
      }, () => isAuthScopeCurrent(scope));
    } catch {
      Alert.alert(translate('app-settings:display.languageSaveFailed'));
    } finally {
      savingLanguage.current = false;
    }
  }

  return (
    <SettingsSection id="display" title={text('app-settings:display.displayAndBackground')} flattened={flattened}>
      <View style={styles.block}>
        <Text style={styles.rowLabel}>{translate('app-settings:display.appearance')}</Text>
        <SettingsSegmentedControl
          id="appearance"
          value={appearance}
          options={APPEARANCE_OPTIONS}
          onChange={onAppearanceChange}
        />
      </View>
      <SettingsDivider />
      <View style={styles.block} testID="settings-language-row">
        <Text style={styles.rowLabel}>{text('app-settings:display.language')}</Text>
        <SettingsSegmentedControl
          id="language"
          value={getAppLanguage()}
          options={LANGUAGE_OPTIONS}
          evenRows
          onChange={(language) => void selectLanguage(language)}
        />
      </View>
      <SettingsDivider />
      <View style={styles.block}>
        <Text style={styles.rowLabel}>{translate('settings:background')}</Text>
        <View testID="settings-wallpaper-grid" style={[styles.wallpaperGrid]}>
          {WALLPAPER_OPTIONS.map((option) => {
            const selected = wallpaper.mode === option.value;
            return (
              <TouchableOpacity
                key={option.value}
                testID={`settings-wallpaper-${option.value}`}
                accessibilityRole="button"
                accessibilityLabel={option.label}
                accessibilityState={{ selected, disabled: savingBackground }}
                disabled={savingBackground}
                style={[styles.wallpaperTile, wide && styles.wallpaperTileWide, selected && styles.wallpaperTileSelected]}
                onPress={() => onWallpaperModeChange(option.value)}
              >
                {option.value === 'photo' ? <SettingsPhoto testID="settings-wallpaper-photo-tile" source={wallpaperPreviewSource} onFailureChange={onPhotoFailure} style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: t.radius.floor }}/> : <Ionicons
                  name={option.icon}
                  color={selected ? t.colors.accent : t.colors.textSecondary}
                  size={t.iconSize.prominent}
                />}
                <Text style={[styles.tileLabel, selected && styles.tileLabelSelected]}>
                  {option.label}
                </Text>
                {selected ? (
                  <Ionicons
                    testID={`settings-wallpaper-${option.value}-checkmark`}
                    style={{position: 'absolute', top: t.spacing.sm, right: t.spacing.sm}}
                    name="checkmark-circle"
                    color={t.colors.accent}
                    size={t.iconSize.standard}
                  />
                ) : null}
              </TouchableOpacity>
            );
          })}
        </View>
      </View>
        {wallpaper.mode === 'photo' ? (
          <View style={[styles.block, styles.photoControls]}>
            <Text style={styles.rowLabel}>{translate('settings:myPhoto')}</Text>
            <SettingsPhoto
                expandable testID="settings-wallpaper-preview"
                source={wallpaperPreviewSource} onFailureChange={onPhotoFailure}
                style={styles.wallpaperPreview}
              />
            <Text accessibilityLiveRegion="polite" style={{ ...t.foundation.typography.body, color: t.colors.textSecondary }}>{photoFailed ? translate('app-settings:display.couldntLoadYourPhotoShowingASample') : status ?? (wallpaper.customImage ? translate('app-settings:display.yourPhotoIsSet') : translate('app-settings:display.chooseAPhotoToApplyItImmediately'))}</Text>
            <View style={styles.actionRow}>
              <GlassButton
                testID="settings-upload-background"
                surfaceTestID="settings-upload-background-surface"
                tone="link"
                style={styles.action}
                contentStyle={styles.secondaryButtonContent}
                busy={savingBackground}
                onPress={onPickBackground}
              >
                {({ contentColor }) => (savingBackground ? (
                  <ActivityIndicator size="small" color={contentColor} />
                ) : (
                  <Text style={[styles.secondaryText, { color: contentColor }]}>{translate('app-settings:display.uploadImage')}</Text>
                ))}
              </GlassButton>
              {wallpaper.customImage ? (
                <GlassButton
                  testID="settings-reset-background"
                  surfaceTestID="settings-reset-background-surface"
                  tone="link"
                  style={styles.action}
                  contentStyle={styles.secondaryButtonContent}
                  busy={savingBackground}
                  onPress={onResetBackground}
                >
                  {({ contentColor }) => (
                    <Text style={[styles.secondaryText, { color: contentColor }]}>{translate('app-settings:display.restoreDefault')}</Text>
                  )}
                </GlassButton>
              ) : null}
            </View>
          </View>
        ) : null}
      <SettingsDivider />
      <View style={styles.block}>
        <SettingsToggleRow
          label={translate('settings:openPersistent')}
          value={openOnStart}
          disabled={!email || !serverUrl}
          help={!serverUrl ? translate('app-settings:display.connectToAServerToUseThis') : !email ? translate('app-settings:display.signInToUseThis') : undefined}
          testID="settings-persistent-session-open-on-start"
          divider={false}
          onValueChange={(value) => setOpenOnStart(serverUrl, email, value)}
        />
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
    wallpaperGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: t.spacing.sm,
    },
    wallpaperTile: {
      width: '47%',
      flexGrow: 1,
      minHeight: t.hitTarget.min,
      paddingHorizontal: t.spacing.md,
      paddingVertical: t.spacing.md,
      borderRadius: t.radius.floor,
      borderWidth: 1,
      borderColor: t.colors.border,
      backgroundColor: t.colors.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
      gap: t.spacing.xs,
    },
    wallpaperTileWide: { width: '22%' },
    wallpaperTileSelected: {
      borderColor: t.colors.accent,
      backgroundColor: t.colors.accentTint,
    },
    tileLabel: {
      ...t.foundation.typography.body,
      color: t.colors.textSecondary,
      textAlign: 'center',
    },
    tileLabelSelected: { color: t.colors.textPrimary, fontWeight: '700' },
    photoControls: { gap: t.spacing.md },
    wallpaperPreview: {
      width: '100%',
      maxWidth: 480,
      maxHeight: 270,
      aspectRatio: 16 / 9,
      alignSelf: 'center',
      borderRadius: t.radius.floor,
      borderWidth: 1,
      borderColor: t.colors.border,
      backgroundColor: t.colors.surfaceMuted,
    },
    actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.sm },
    action: { flex: 1, minWidth: 140 },
    secondaryButtonContent: { minHeight: t.foundation.minHeight.secondary },
    secondaryText: {
      ...t.foundation.typography.body,
      fontWeight: '600',
    },
  });
}
