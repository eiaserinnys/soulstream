import { useTranslation } from 'react-i18next';
import { Text, type StyleProp, type TextStyle } from 'react-native';
import { useIdentifierStyle } from '../agents/agentParts';
import { WrappedText } from '../context/contextText';

const SLOT = '\u0000';

/** 번역 문장 가운데 식별자 값만 고정폭으로 쓴다. `slot`은 문장에서 값이 들어가는 자리 이름이다. */
export function IdentifierSentence({ textKey, slot, value, style }: { textKey: string; slot: string; value: string; style?: StyleProp<TextStyle> }) {
  const { t: translate } = useTranslation();
  const identifier = useIdentifierStyle();
  const [before, after] = translate(textKey, { [slot]: SLOT }).split(SLOT);
  return <WrappedText selectable style={style}>{before}<Text style={identifier}>{value}</Text>{after}</WrappedText>;
}
