import { useTranslation } from 'react-i18next';
import { Platform, Text, type TextProps, type TextStyle } from 'react-native';
import type { Translate } from '../../../../../packages/wire-schema/src/agent_profile_context';

/** wire-schema 선언이 웹 키(`agents.x.y`)로 준 문구 키를 앱 사전 키(`agents:x.y`)로 바꿔 읽는 번역 함수. */
export function useContextTranslate(): Translate {
  const { t } = useTranslation();
  return (key, options) => t(key.replace(/^agents\./, 'agents:'), options);
}

const wordWrap: TextStyle | undefined = Platform.OS === 'web' ? ({ wordBreak: 'keep-all', overflowWrap: 'anywhere' } as TextStyle) : undefined;

/** 여러 단어로 된 글은 낱말 가운데서 끊지 않고 어절 단위로 줄바꿈한다. */
export function WrappedText({ style, ...props }: TextProps) {
  return <Text lineBreakStrategyIOS="hangul-word" {...props} style={[style, wordWrap]}/>;
}
