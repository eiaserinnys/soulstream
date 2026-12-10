import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { McpServerIcon } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { searchBrands, suggestBrands, type Brand } from '../../../../../packages/wire-schema/src/agent_profile_mcp_icons';
import { createApiClient } from '../../../api/client';
import { ImagePicker } from '../../../hooks/attachmentPickers';
import { useTokens, type DesignTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { GroupedGlassRow, GroupedGlassSheet } from '../../planner/GroupedGlassSheet';
import { WrappedText } from '../context/contextText';
import { portraitMime } from '../imageMime';
import { SettingsAction, SettingsInput, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPickerSheet } from '../SettingsOptionRow';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';
import { McpIcon } from './McpIcon';
import { McpIconSymbols } from './McpIconSymbols';

const brandRequests = new Map<string, Promise<Brand[]>>();
function brandsFor(serverUrl: string) {
  let request = brandRequests.get(serverUrl);
  if (!request) {
    request = createApiClient(serverUrl).getMcpBrandIcons().catch(error => {
      brandRequests.delete(serverUrl);
      throw error;
    });
    brandRequests.set(serverUrl, request);
  }
  return request;
}

type Mode = 'brand' | 'symbol' | 'upload';
export function McpIconPicker({ serverUrl, id, name, url, value, onChange, onClose }: {
  serverUrl: string; id: string; name: string; url: string; value: McpServerIcon | null;
  onChange(icon: McpServerIcon | null): void; onClose(): void;
}) {
  const { t: tr } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const layout = useMemo(() => makeLayout(t), [t]);
  const selectedMode = useRef<View>(null);
  const [mode, setMode] = useState<Mode>(value?.kind ?? 'brand');
  const [brands, setBrands] = useState<Brand[] | null>(null);
  const [brandError, setBrandError] = useState(false);
  const [brandAttempt, setBrandAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'limits' | 'upload' | null>(null);
  useEffect(() => {
    if (mode !== 'brand') return;
    let active = true;
    setBrandError(false);
    setBrands(null);
    brandsFor(serverUrl).then(items => { if (active) { setBrands(items); setBrandError(false); } }).catch(() => { if (active) setBrandError(true); });
    return () => { active = false; };
  }, [mode, serverUrl, brandAttempt]);
  const suggestions = suggestBrands(brands ?? [], id, name, url);
  const found = search.trim() ? searchBrands(brands ?? [], search) : suggestions;
  const pickImage = async () => {
    if (busy) return;
    setError(null);
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(tr('app-settings:settingsContent.permissionRequired'), tr('app-settings:settingsContent.allowAccessToYourPhotoLibrary'));
      return;
    }
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, quality: 1, base64: true });
    if (picked.canceled) return;
    const data = picked.assets[0].base64;
    const bytes = data ? data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) : 0;
    if (!data || !['image/png', 'image/jpeg', 'image/webp'].includes(portraitMime(data) ?? '') || bytes > 262144) {
      setError('limits'); return;
    }
    setBusy(true);
    try { onChange({ kind: 'upload', ...await createApiClient(serverUrl).uploadMcpServerIcon(data) }); }
    catch { setError('upload'); }
    finally { setBusy(false); }
  };
  return <SettingsPickerSheet title={tr('mcp:chooseIcon')} onClose={onClose} testID="mcp-icon-sheet" closeTestID="mcp-icon-close" initialFocus={selectedMode}>
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={{ gap: t.spacing.md }}>
      <View testID="mcp-icon-preview-row" style={layout.preview}>
        <McpIcon server={{ id: id || 'M', icon: value }} serverUrl={serverUrl}/>
        <SettingsAction testID="mcp-icon-initial" label={tr('mcp:useInitial')} onPress={() => onChange(null)}/>
      </View>
      <SettingsSegmentedControl<Mode> id="mcp-icon-mode" intrinsicOptions wrap selectedRef={selectedMode} value={mode} onChange={setMode} options={[
        { value: 'brand', label: tr('mcp:searchBrands') },
        { value: 'symbol', label: tr('mcp:chooseSymbol') },
        { value: 'upload', label: tr('mcp:uploadImage') },
      ]}/>
      {mode === 'brand' ? <View style={{ gap: t.spacing.md }}>
        <SettingsInput label="" testID="mcp-brand-search" accessibilityLabel={tr('mcp:searchBrandNames')} placeholder={tr('mcp:searchBrandNames')}
          value={search} onChangeText={setSearch} autoCapitalize="none" autoCorrect={false}/>
        {brandError ? <View style={layout.brandFailure}>
          <WrappedText accessibilityRole="alert" style={[styles.errorHelp, styles.grow]}>{tr('mcp:brandLoadFailed')}</WrappedText>
          <SettingsAction testID="mcp-brand-retry" label={tr('mcp:retry')} onPress={() => setBrandAttempt(attempt => attempt + 1)}/>
        </View> : !brands ? <FrameLoading inline testID="mcp-brand-loading"/>
            : <>
              {!search && suggestions.length ? <Text style={styles.help}>{tr('mcp:suggestions')}</Text> : null}
              {found.length ? <GroupedGlassSheet>{found.map(item => <GroupedGlassRow key={item.slug}
                testID={`mcp-icon-brand-${item.slug}`} selected={value?.kind === 'brand' && value.slug === item.slug}
                accessibilityLabel={item.title} onPress={() => onChange({ kind: 'brand', slug: item.slug, hex: `#${item.hex}` })}
                style={layout.brandRow}>
                <McpIcon server={{ id: item.slug, icon: { kind: 'brand', slug: item.slug, hex: `#${item.hex}` } }} serverUrl={serverUrl}/>
                <WrappedText style={[styles.body, { flex: 1 }]}>{item.title}</WrappedText>
              </GroupedGlassRow>)}</GroupedGlassSheet> : search.trim() ? <WrappedText style={styles.help}>{tr('app-settings:settingsOptionRow.noSearchResults')}</WrappedText> : null}
            </>}
      </View> : null}
      {mode === 'symbol' ? <McpIconSymbols value={value} onChange={onChange}/> : null}
      {mode === 'upload' ? <View style={{ gap: t.spacing.md }}>
        <WrappedText testID="mcp-icon-upload-limits" accessibilityRole={error === 'limits' ? 'alert' : undefined} style={error === 'limits' ? styles.errorHelp : styles.body}>{tr('mcp:imageLimits')}</WrappedText>
        <View style={styles.actions}><SettingsAction testID="mcp-icon-upload" label={tr('mcp:selectImage')} busy={busy} onPress={() => void pickImage()}/></View>
        {error === 'upload' ? <WrappedText testID="mcp-icon-upload-error" accessibilityRole="alert" style={styles.errorHelp}>{tr('mcp:uploadFailed')}</WrappedText> : null}
      </View> : null}
    </ScrollView>
  </SettingsPickerSheet>;
}

function makeLayout(t: DesignTokens) {
  return StyleSheet.create({
    preview: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: t.spacing.sm },
    brandRow: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm, padding: t.cardLayout.padding },
    brandFailure: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm },
  });
}
