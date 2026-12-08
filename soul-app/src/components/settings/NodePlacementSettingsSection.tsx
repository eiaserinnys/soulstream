import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { DefaultExecutionNodeSection, useDefaultExecutionNode } from './DefaultExecutionNodeSection';
import { SessionIsolationSection, useSessionIsolation } from './SessionIsolationSection';
import { SettingsSection } from './SettingsSection';
import { useSettingsSaveScope } from './SettingsWorkspaceContext';

export function NodePlacementSettingsSection({ flattened, serverUrl, active }: { flattened: boolean; serverUrl: string; active: boolean }) {
  return <NodePlacementForm key={serverUrl} flattened={flattened} serverUrl={serverUrl} active={active} />;
}

function NodePlacementForm({ flattened, serverUrl, active }: { flattened: boolean; serverUrl: string; active: boolean }) {
  const { t: translate } = useTranslation();
  const defaultNode = useDefaultExecutionNode(serverUrl);
  const isolation = useSessionIsolation(serverUrl);
  const [saving, setSaving] = useState(false);
  const dirty = useRef({ defaultNode: false, isolation: false });
  dirty.current = { defaultNode: defaultNode.changed, isolation: isolation.changed };

  useEffect(() => {
    if (active && serverUrl && !dirty.current.defaultNode) void defaultNode.load();
  }, [active, serverUrl, defaultNode.load]);
  useEffect(() => {
    if (active && serverUrl && !dirty.current.isolation) void isolation.load();
  }, [active, serverUrl, isolation.load]);

  useSettingsSaveScope('node-placement', {
    dirty: defaultNode.changed || isolation.changed,
    busy: saving,
    canSave: defaultNode.sendable || isolation.sendable,
    save: async () => {
      if (saving) return;
      setSaving(true);
      await defaultNode.save();
      await isolation.save();
      setSaving(false);
    },
    discard: () => { defaultNode.discard(); isolation.discard(); },
  });

  return <View testID="settings-section-node-placement">
    <SettingsSection id="node-placement-groups" title={translate('settings:tabs.node_placement.label')} flattened={flattened} fullWidthChildIndexes={[0, 1]}>
      <DefaultExecutionNodeSection setting={defaultNode} disabled={saving} />
      <SessionIsolationSection setting={isolation} disabled={saving} />
    </SettingsSection>
  </View>;
}
