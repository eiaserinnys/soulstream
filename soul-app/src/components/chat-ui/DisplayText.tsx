import { Platform, Text, type TextProps } from 'react-native';

const keepWords = Platform.OS === 'web' ? { wordBreak: 'keep-all', overflowWrap: 'anywhere' } as const : null;

/** Text for display parts: Korean breaks between words, a single long word still wraps. */
export function DisplayText({ style, ...props }: TextProps) {
  return <Text lineBreakStrategyIOS="hangul-word" {...props} style={[keepWords as never, style]} />;
}
