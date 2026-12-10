import { useTranslation } from 'react-i18next';
import { useOptionalLayoutContinuity } from '../navigation/LayoutContinuityContext';
import { SETTINGS_WORKSPACE_CONTINUITY_KEY, type SettingsWorkspaceContinuityState } from '../navigation/settingsWorkspaceContinuity';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BackHandler, Platform, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AppKeyboardAvoidingView } from '../components/AppKeyboardAvoidingView';
import { GlassButton } from '../components/GlassSurface';
import { SettingsCategorySidebar, settingsSidebarTextInset } from '../components/settings/SettingsCategorySidebar';
import { SETTINGS_CATEGORIES, findSettingsCategory, type SettingsCategory } from '../components/settings/settingsCategories';
import { SettingsWorkspaceContext, confirmSettingsDiscard, SETTINGS_LIST_DESTINATIONS, mcpTabOf, type SettingsSaveScope, type SettingsDestinationKey, type SettingsDestinations, type SettingsPersistentDestination } from '../components/settings/SettingsWorkspaceContext';
import { useDashboardAdminStatus } from '../components/settings/useDashboardAdminStatus';
import { TABLET_BREAKPOINT, useDeviceType, useTokens, type DesignTokens } from '../theme';
import { usePhoneRailMode } from '../navigation/tabContract';
import { SettingsContent } from './SettingsContent';
import { useDuoSideBand } from '../navigation/duoSideBand';
import { useRegisterDuoRailOverride, type PhoneRailAction } from '../navigation/phoneRailActions';

/** 2열 폼을 켜는 최소 폭. 듀오 바깥 화면(678×466) 가로에서는 1열을 유지한다. */
export const SETTINGS_FORM_COLUMNS_MIN_WIDTH = 700;

interface Props {
  extraBottomPadding?: number;
  bottomSafeAreaOwner?: 'screen' | 'parent' | 'columns';
  topSafeAreaOwner?: 'parent' | 'columns';
  showTitle?: boolean;
  flattened?: boolean;
  category?: SettingsCategory;
  preserveSections?: boolean;
  showAdmin?: boolean;
  onClose?: () => void;
  connectionOnly?: boolean;
  registerCloseRequest?: (close: () => void) => void;
  initialPersistentDestination?: SettingsPersistentDestination;
  active?: boolean;
  singleColumn?: boolean;
}

/** All three entry points share this stable host and the production form controllers. */
export function SettingsScreen({ extraBottomPadding = 0, bottomSafeAreaOwner = 'screen', topSafeAreaOwner = 'parent', flattened = false, category: initialCategory, showAdmin, onClose, connectionOnly = false, registerCloseRequest, initialPersistentDestination, active: screenActive = true, singleColumn = false }: Props = {}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const insets = useSafeAreaInsets();
  const columnBottomInset = bottomSafeAreaOwner === 'columns' ? insets.bottom : 0;
  const styles = useMemo(() => makeStyles(t), [t]);
  const window = useWindowDimensions();
  const device = useDeviceType();
  const railMode = usePhoneRailMode();
  const duo = useDuoSideBand();
  const [width, setWidth] = useState(window.width);
  const wide = !connectionOnly && !singleColumn && device !== 'phone' && width >= TABLET_BREAKPOINT;
  const detectedAdmin = useDashboardAdminStatus(showAdmin === undefined);
  const isAdmin = showAdmin ?? detectedAdmin;
  const continuity = useOptionalLayoutContinuity();
  const ownsSavedWorkspace = !connectionOnly && initialCategory === undefined && initialPersistentDestination === undefined;
  const savedWorkspace = ownsSavedWorkspace ? continuity?.getViewState<SettingsWorkspaceContinuityState>(SETTINGS_WORKSPACE_CONTINUITY_KEY) : undefined;
  const [category, setCategory] = useState<SettingsCategory | null>(connectionOnly ? 'connection' : initialCategory ?? savedWorkspace?.category ?? null);
  const [destinations, setDestinations] = useState<SettingsDestinations>(() => ({
    accessLinks: savedWorkspace?.accessLinks ?? SETTINGS_LIST_DESTINATIONS.accessLinks,
    agents: savedWorkspace?.agents ?? SETTINGS_LIST_DESTINATIONS.agents,
    contextBundles: savedWorkspace?.contextBundles ?? SETTINGS_LIST_DESTINATIONS.contextBundles,
    jobs: savedWorkspace?.jobs ?? SETTINGS_LIST_DESTINATIONS.jobs,
    mcp: savedWorkspace?.mcp ?? SETTINGS_LIST_DESTINATIONS.mcp,
    persistent: initialPersistentDestination ?? savedWorkspace?.persistent ?? SETTINGS_LIST_DESTINATIONS.persistent,
    skills: savedWorkspace?.skills ?? SETTINGS_LIST_DESTINATIONS.skills,
    users: savedWorkspace?.users ?? SETTINGS_LIST_DESTINATIONS.users,
    webhooks: savedWorkspace?.webhooks ?? SETTINGS_LIST_DESTINATIONS.webhooks,
  }));
  const setDestination = useCallback(<K extends SettingsDestinationKey>(key: K, value: SettingsDestinations[K]) =>
    setDestinations(current => ({ ...current, [key]: value })), []);
  useEffect(() => {
    if (ownsSavedWorkspace) continuity?.setViewState(SETTINGS_WORKSPACE_CONTINUITY_KEY, { category, ...destinations });
  }, [continuity, ownsSavedWorkspace, category, destinations]);
  const [scopes, setScopes] = useState<Partial<Record<SettingsCategory, SettingsSaveScope>>>({});
  const register = useCallback((id: SettingsCategory, scope: SettingsSaveScope | null) => setScopes(current => {
    const next = { ...current }; if (scope) next[id] = scope; else delete next[id]; return next;
  }), []);
  const active = category ?? (wide ? 'display' : null);
  useEffect(() => { if (isAdmin === false && findSettingsCategory(category)?.adminOnly) setCategory('display'); }, [category, isAdmin]);
  const guard = useCallback((id: SettingsCategory, action: () => void) => {
    const scope = scopes[id];
    if (scope?.dirty) confirmSettingsDiscard(() => { scope.discard(); action(); }, () => setCategory(id));
    else action();
  }, [scopes]);
  const leave = useCallback((after?: () => void) => {
    const done = () => { onClose?.(); after?.(); };
    const dirty = SETTINGS_CATEGORIES.find(item => scopes[item.id]?.dirty);
    if (dirty) confirmSettingsDiscard(() => { Object.values(scopes).forEach(scope => scope?.discard()); done(); }, () => setCategory(dirty.id));
    else done();
  }, [scopes, onClose]);
  const close = useCallback(() => leave(), [leave]);
  useEffect(() => { registerCloseRequest?.(close); }, [close, registerCloseRequest]);
  const entry = findSettingsCategory(active);
  const nested = entry?.nested;
  const destination = nested ? destinations[nested.destination] : undefined;
  const columns = width - (wide ? 240 : 0) >= SETTINGS_FORM_COLUMNS_MIN_WIDTH;
  const split = !!nested?.sideBySide && columns;
  const nestedSettings = !split && !!destination && destination.kind !== 'list';
  const back = useCallback(() => {
    if (split && entry) { guard(entry.id, () => setCategory(null)); return; }
    if (!entry?.nested || !destination || destination.kind === 'list') { setCategory(null); return; }
    const key = entry.nested.destination;
    if (destination.kind === 'history') setDestination(key, { ...destination, kind: 'editor' });
    else guard(entry.id, () => key === 'mcp' ? setDestination(key, { kind: 'list', tab: mcpTabOf(destinations.mcp) }) : setDestination(key, { kind: 'list' }));
  }, [split, entry, destination, destinations.mcp, guard, setDestination]);
  const hasNestedDestination = SETTINGS_CATEGORIES.some(({ nested: item }) => !!item && !(item.sideBySide && columns) && destinations[item.destination].kind !== 'list');
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!connectionOnly && (category || hasNestedDestination)) { back(); return true; }
      return false;
    });
    return () => subscription.remove();
  }, [category, hasNestedDestination, connectionOnly, back]);
  const title = connectionOnly ? translate('app-settings:settingsScreen.connectToAServer') : entry ? translate(entry.labelKey) : translate('settings:title');
  const scope = entry && (!destination || (split && destination.kind !== 'overview') || destination.kind === 'editor' || destination.kind === 'profile' || destination.kind === 'server') ? scopes[entry.id] : null;
  const changeConnection = useCallback((action: () => void) => {
    const dirty = SETTINGS_CATEGORIES.find(item => item.id !== 'connection' && scopes[item.id]?.dirty);
    if (dirty) confirmSettingsDiscard(() => { Object.entries(scopes).forEach(([id, scope]) => { if (id !== 'connection') scope?.discard(); }); action(); }, () => setCategory(dirty.id));
    else action();
  }, [scopes]);
  const context = useMemo(() => ({ category: active, wide, columns, screenActive, destinations, setDestination, register, select: setCategory, guard, changeConnection, leave }), [active, wide, columns, screenActive, destinations, setDestination, register, guard, changeConnection, leave]);
  const railBack = nestedSettings || (!!active && !wide);
  const railActions: PhoneRailAction[] = [
    { id: 'back', label: railBack ? translate('app-settings:settingsScreen.back') : translate('app-settings:settingsScreen.closeSettings'), icon: railBack ? 'chevron-back' : 'close', onPress: railBack ? back : close },
    ...(nested?.create && (split || destination?.kind === 'list') ? [{ id: nested.create.id, label: translate(nested.create.labelKey), icon: 'add' as const, onPress: () => entry && guard(entry.id, () => setDestination(nested.destination, { kind: 'editor' })) }] : []),
  ];
  useRegisterDuoRailOverride('settings', duo && screenActive && !connectionOnly && (!!active || !!onClose), railActions);
  const ownsTop = topSafeAreaOwner === 'columns';
  const columnEdges = ownsTop && wide ? ['top' as const] : [];
  const header = !(duo && !wide && !active && !onClose) ? <View testID="settings-modal-header" style={[styles.header, wide && styles.detailHeader]}>
    {!duo && !connectionOnly && !wide && active && !nestedSettings ? <GlassButton testID="settings-modal-back" accessibilityLabel={translate('app-settings:settingsScreen.backToAllSettings')} iconOnly size="compact" borderRadius={t.foundation.radius.capsule} frameStyle={styles.headerBack} onPress={back}><Ionicons name="chevron-back" size={t.iconSize.standard} color={t.colors.textPrimary}/></GlassButton> : null}
    {!duo && nested && nestedSettings ? <GlassButton testID="settings-modal-back" accessibilityLabel={translate(nested.backLabelKey)} iconOnly size="compact" borderRadius={t.foundation.radius.capsule} frameStyle={styles.headerBack} onPress={back}><Ionicons name="chevron-back" size={t.iconSize.standard} color={t.colors.textPrimary}/></GlassButton> : null}
    <Text style={[styles.title, wide && styles.singleLineTitle]} numberOfLines={wide ? 1 : undefined}>{title}</Text>
    {!duo && onClose ? <GlassButton testID="settings-modal-close" accessibilityLabel={translate('app-settings:settingsScreen.closeSettings')} iconOnly size="compact" borderRadius={t.foundation.radius.capsule} frameStyle={styles.headerClose} onPress={close}><Ionicons name="close" size={t.iconSize.standard} color={t.colors.textPrimary}/></GlassButton> : null}
  </View> : null;
  return <SettingsWorkspaceContext.Provider value={context}>
    <SafeAreaView testID="settings-safe-area" style={styles.root} edges={flattened ? (ownsTop && !wide ? ['top'] : []) : {
      left: 'additive',
      right: railMode ? 'off' : 'additive',
      top: 'additive',
      bottom: bottomSafeAreaOwner === 'screen' ? 'additive' : 'off',
    }} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <AppKeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {wide ? <View testID="settings-header-row" style={styles.wide}>
          <SafeAreaView testID="settings-header-sidebar-cell" edges={columnEdges} style={styles.sidebar}>
            <View testID="settings-sidebar-header" accessibilityRole="header" style={[styles.header, styles.sidebarHeader]}><Text style={[styles.title, styles.singleLineTitle]} numberOfLines={1}>{translate('settings:title')}</Text></View>
          </SafeAreaView>
          <SafeAreaView testID="settings-header-detail-cell" edges={columnEdges} style={styles.root}>{header}</SafeAreaView>
        </View> : header}
        <View testID={wide ? 'settings-wide-layout' : 'settings-compact-layout'} style={[styles.body, wide && styles.wide]}>
          <ScrollView testID={wide ? 'settings-sidebar-scroll' : 'settings-phone-index'} style={[wide ? styles.sidebar : styles.root, (connectionOnly || (!wide && active)) && styles.hidden]} accessibilityElementsHidden={connectionOnly || (!wide && active !== null)} importantForAccessibility={connectionOnly || (!wide && active !== null) ? 'no-hide-descendants' : 'auto'} contentContainerStyle={[styles.index, { paddingBottom: t.spacing.xl + columnBottomInset }]}>
            {!wide ? <View style={styles.introduction}><Text style={styles.introTitle}>{translate('app-settings:settingsScreen.myWorkspace')}</Text><Text style={styles.help}>{translate('app-settings:settingsScreen.chooseASettingToChange')}</Text></View> : null}
            <SettingsCategorySidebar compact={!wide} selected={active} onSelect={setCategory} showAdmin={isAdmin === true} dirty={Object.keys(scopes).filter(id => scopes[id as SettingsCategory]?.dirty) as SettingsCategory[]}/>
          </ScrollView>
          <View style={[styles.root, !active && styles.hidden, { paddingBottom: columnBottomInset }]} accessibilityElementsHidden={!active} importantForAccessibility={!active ? 'no-hide-descendants' : 'auto'}>
            <SettingsContent flattened category={active ?? 'display'} isAdmin={isAdmin} connectionOnly={connectionOnly}/>
            {scope ? <View testID="settings-active-footer" style={[styles.footer, { paddingBottom: t.spacing.md + extraBottomPadding }]}>
              {scope.dirty ? <GlassButton accessibilityLabel={translate('settings:discard')} tone="link" onPress={() => active && guard(active, () => undefined)} style={styles.footerAction}>{({ contentColor }) => (<Text style={[styles.actionText, { color: contentColor }]}>{translate('settings:discard')}</Text>)}</GlassButton> : null}
              <GlassButton variant="primary" testID={scope.saveTestID ?? 'settings-scope-save'} accessibilityLabel={scope.saveLabel ?? translate('accounts:common.save')} busy={scope.busy} disabled={scope.canSave === false} onPress={() => void scope.save()} style={styles.footerAction}>{({ contentColor }) => (<Text style={[styles.primaryText, { color: contentColor }]}>{scope.busy ? translate('app-settings:settingsScreen.working') : scope.saveLabel ?? translate('accounts:common.save')}</Text>)}</GlassButton>
            </View> : null}
          </View>
        </View>
      </AppKeyboardAvoidingView>
    </SafeAreaView>
  </SettingsWorkspaceContext.Provider>;
}
function makeStyles(t: DesignTokens) { return StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0 }, body: { flex: 1, minHeight: 0 }, wide: { flexDirection: 'row' }, hidden: { display: 'none' },
  sidebar: { width: 240, flexGrow: 0, borderRightWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, backgroundColor: t.colors.surfaceMuted }, index: { paddingBottom: t.spacing.xl },
  sidebarHeader: { paddingHorizontal: settingsSidebarTextInset(t) }, detailHeader: { flexWrap: 'nowrap' },
  header: { minHeight: t.hitTarget.min + t.uiSpacing.md * 2, paddingHorizontal: t.foundation.pageInset, paddingVertical: t.uiSpacing.md, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', gap: t.uiSpacing.sm },
  // 헤더 끝 아이콘 단추는 hit frame 여백만큼 바깥으로 당겨 시각 원의 끝을 카드 끝선에 맞춘다(CardDetail.styles의 iconOverhang 관례).
  headerBack: { marginLeft: -(t.hitTarget.min - t.foundation.iconFrame.compact) / 2 },
  headerClose: { marginRight: -(t.hitTarget.min - t.foundation.iconFrame.compact) / 2 },
  title: { flex: 1, ...t.foundation.typography.navigation, color: t.colors.textPrimary }, singleLineTitle: { minWidth: 0 }, actionText: { ...t.foundation.typography.body, fontWeight: '600' }, primaryText: { ...t.foundation.typography.body, color: t.colors.accentText, fontWeight: '700' },
  introduction: { padding: t.foundation.pageInset, gap: t.spacing.sm }, introTitle: { ...t.foundation.typography.section, color: t.colors.textPrimary }, help: { ...t.foundation.typography.body, color: t.colors.textSecondary },
  footer: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.sm, padding: t.cardLayout.padding, borderTopWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border }, footerAction: { flex: 1, minWidth: 140 },
}); }

export function FirstConnectionSettingsScreen() { return <SettingsScreen connectionOnly showTitle/>; }
