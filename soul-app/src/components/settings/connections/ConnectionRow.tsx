import type { ReactNode, Ref } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';

import { useTokens } from '../../../theme';
import { DisplayText } from '../../chat-ui/DisplayText';
import { useSettingsFormStyles } from '../SettingsFormParts';
import { anywhere } from './textStyles';

export interface MetaPiece { text: string; danger?: boolean }

/** 눌러서 상세로 가는 행. 이름은 한 줄 말줄임이고 아랫줄은 아래 부품으로 쌓으며, 끝의 표시는 글 묶음의 세로 가운데에 선다. */
export function ConnectionRow({ testID, title, dim = false, last = false, rowRef, onPress, children }: {
  testID: string; title: string; dim?: boolean; last?: boolean; rowRef?: Ref<View>; onPress(): void; children: ReactNode;
}) {
  const t = useTokens();
  const form = useSettingsFormStyles();
  return <TouchableOpacity ref={rowRef} testID={testID} accessibilityRole="button" accessibilityLabel={title} onPress={onPress} style={[form.listRow, last && { borderBottomWidth: 0 }]}>
    <View style={form.grow}>
      <Text selectable numberOfLines={1} style={[form.body, dim && { color: t.colors.textMuted }]}>{title}</Text>
      {children}
    </View>
    <Text style={form.disclosure}>›</Text>
  </TouchableOpacity>;
}

/** 한 줄 말줄임 보조 줄. `identifier`면 고정폭이다. */
export function ConnectionLine({ text, dim = false, identifier = false }: { text: string; dim?: boolean; identifier?: boolean }) {
  const t = useTokens();
  const form = useSettingsFormStyles();
  return <Text selectable numberOfLines={1} style={[form.meta, identifier && form.identifier, dim && { color: t.colors.textMuted }]}>{text}</Text>;
}

/** 가운뎃점으로 이은 나열 줄. 어절 단위로 줄이 넘어가고 위험한 조각만 위험색이다. */
export function ConnectionFlow({ pieces, dim = false }: { pieces: readonly MetaPiece[]; dim?: boolean }) {
  const t = useTokens();
  const form = useSettingsFormStyles();
  if (!pieces.length) return null;
  return <DisplayText selectable style={[form.meta, dim && { color: t.colors.textMuted }]}>
    {pieces.map((piece, index) => <Text key={index} style={piece.danger ? { color: t.colors.errorText } : undefined}>{index ? ' · ' : ''}{piece.text}</Text>)}
  </DisplayText>;
}

/** 읽기 전용 기록 한 건: 위에 상태, 아래에 나열 줄과 식별자. 오른쪽 끝의 조작은 `action`이다. */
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

