import type { ReactNode, Ref } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';

import { useTokens } from '../../../theme';
import { DisplayText } from '../../chat-ui/DisplayText';
import { useSettingsFormStyles } from '../SettingsFormParts';
import { anywhere } from './textStyles';

export interface MetaPiece { text: string; danger?: boolean }

export function ConnectionRow({ testID, title, dim = false, last = false, rowRef, onPress, children }: {
  testID: string; title: string; dim?: boolean; last?: boolean; rowRef?: Ref<View>; onPress(): void; children: ReactNode;
}) {
  const t = useTokens();
  const form = useSettingsFormStyles();
  return <TouchableOpacity ref={rowRef} testID={testID} accessibilityRole="button" accessibilityLabel={title} onPress={onPress} style={[form.listRow, { minHeight: t.hitTarget.min, alignSelf: 'stretch' }, last && { borderBottomWidth: 0 }]}>
    <View style={form.grow}>
      <Text selectable numberOfLines={1} style={[form.body, dim && { color: t.colors.textMuted }]}>{title}</Text>
      {children}
    </View>
    <Text style={form.disclosure}>›</Text>
  </TouchableOpacity>;
}

export function ConnectionLine({ text, dim = false, identifier = false }: { text: string; dim?: boolean; identifier?: boolean }) {
  const t = useTokens();
  const form = useSettingsFormStyles();
  return <Text selectable numberOfLines={1} style={[form.meta, identifier && form.identifier, dim && { color: t.colors.textMuted }]}>{text}</Text>;
}

const SEPARATOR = ' ·\u00A0';

function flowRuns(pieces: readonly MetaPiece[]) {
  const runs: { text: string; danger: boolean }[] = [];
  pieces.forEach(piece => {
    const danger = Boolean(piece.danger);
    const last = runs[runs.length - 1];
    if (!last) runs.push({ text: piece.text, danger });
    else if (!danger && !last.danger) last.text += `${SEPARATOR}${piece.text}`;
    else if (!danger) runs.push({ text: `${SEPARATOR}${piece.text}`, danger });
    else if (!last.danger) { last.text += SEPARATOR; runs.push({ text: piece.text, danger }); }
    else runs.push({ text: piece.text, danger });
  });
  return runs;
}

export function ConnectionFlow({ pieces, dim = false }: { pieces: readonly MetaPiece[]; dim?: boolean }) {
  const t = useTokens();
  const form = useSettingsFormStyles();
  if (!pieces.length) return null;
  return <DisplayText selectable style={[form.meta, dim && { color: t.colors.textMuted }]}>
    {flowRuns(pieces).map((run, index) => run.danger ? <Text key={index} style={{ color: t.colors.errorText }}>{run.text}</Text> : run.text)}
  </DisplayText>;
}

export function ConnectionRecord({ testID, title, danger = false, pieces, identifier, notice, noticeID, action, last }: {
  testID: string; title: string; danger?: boolean; pieces: readonly MetaPiece[]; identifier?: string; notice?: string; noticeID?: string; action?: ReactNode; last: boolean;
}) {
  const t = useTokens();
  const form = useSettingsFormStyles();
  return <View testID={testID} style={[form.listRow, last && { borderBottomWidth: 0 }]}>
    <View style={form.grow}>
      <Text selectable style={[form.body, danger && { color: t.colors.errorText }]}>{title}</Text>
      <ConnectionFlow pieces={pieces} />
      {identifier ? <Text selectable style={[form.meta, form.identifier, anywhere]}>{identifier}</Text> : null}
      {notice ? <Text testID={noticeID} accessibilityRole="alert" style={form.errorHelp}>{notice}</Text> : null}
    </View>
    {action}
  </View>;
}

