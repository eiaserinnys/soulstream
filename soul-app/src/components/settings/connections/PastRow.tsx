import { Text } from 'react-native';

import { SettingsListRow, useSettingsFormStyles } from '../SettingsFormParts';

export function PastRow({ testID, title, count, expanded, onPress }: { testID: string; title: string; count: number; expanded: boolean; onPress(): void }) {
  const form = useSettingsFormStyles();
  return <SettingsListRow testID={testID} title={title} expanded={expanded} divider={expanded} trailing={<Text style={form.meta}>{count}</Text>} onPress={onPress} />;
}
