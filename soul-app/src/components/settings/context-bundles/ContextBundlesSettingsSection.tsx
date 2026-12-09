import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTokens } from '../../../theme';
import { useSettingsWorkspace, type SettingsContextBundleDestination, type SettingsWorkspaceState } from '../SettingsWorkspaceContext';
import { ContextBundleEditor } from './ContextBundleEditor';
import { ContextBundleList } from './ContextBundleList';
import { ContextBundleOverview } from './ContextBundleOverview';
import { useContextBundleSettings } from './useContextBundleSettings';

interface Props { serverUrl: string; active: boolean }

export function ContextBundlesSettingsSection(props: Props) {
  const workspace = useSettingsWorkspace();
  return workspace ? <ContextBundlesWorkspace {...props} workspace={workspace}/> : null;
}

function ContextBundlesWorkspace({ serverUrl, active, workspace }: Props & { workspace: SettingsWorkspaceState }) {
  const t = useTokens();
  const visible = active && (workspace.screenActive ?? true);
  const destination = workspace.destinations.contextBundles;
  const setDestination = (next: SettingsContextBundleDestination) => workspace.setDestination('contextBundles', next);
  const bundles = useContextBundleSettings({ serverUrl, visible, destination, setDestination });
  const split = workspace.columns;
  const first = bundles.setting.payload?.[0]?.bundle_id;

  useEffect(() => {
    if (visible && split && destination.kind === 'list' && first) setDestination({ kind: 'editor', bundleId: first });
  }, [visible, split, destination.kind, first]);

  const select = (next: SettingsContextBundleDestination) => {
    const same = destination.kind === 'editor' && next.kind === 'editor' && destination.bundleId === next.bundleId;
    if (!same) workspace.guard('context-bundles', () => { bundles.dismissDeleted(); setDestination(next); });
  };

  if (destination.kind === 'overview') {
    return visible ? <ContextBundleOverview serverUrl={serverUrl} onBack={() => setDestination({ kind: 'list' })}/> : null;
  }
  const bundleId = destination.kind === 'editor' ? destination.bundleId : undefined;
  const listHidden = !split && destination.kind !== 'list';

  return <View testID="context-bundles-panel" style={{ flex: 1, minHeight: 0, flexDirection: split ? 'row' : 'column' }}>
    <View testID="context-bundles-list-pane" style={split
      ? { width: t.tabletShell.folderPane.minWidth, borderRightWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border }
      : { flex: listHidden ? 0 : 1, minHeight: 0 }}>
      <ContextBundleList bundles={bundles} hidden={listHidden} split={split} selectedId={bundleId} onSelect={select}/>
    </View>
    {destination.kind === 'editor' ? <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
      <ContextBundleEditor bundles={bundles} bundleId={bundleId}/>
    </View> : split ? <View style={{ flex: 1 }}/> : null}
  </View>;
}
