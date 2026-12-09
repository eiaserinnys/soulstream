import { Text } from 'react-native';

import { SettingsListRow, useSettingsFormStyles } from '../SettingsFormParts';

/** 지난 항목(폐기, 만료)을 개수와 함께 접어 두는 줄. 누르면 그 아래가 펼쳐진다. */
export function PastRow({ testID, title, count, expanded, onPress }: { testID: string; title: string; count: number; expanded: boolean; onPress(): void }) {
  const form = useSettingsFormStyles();
  return <SettingsListRow testID={testID} title={title} expanded={expanded} divider={expanded} trailing={<Text style={form.meta}>{count}</Text>} onPress={onPress} />;
}
