import { Text, type StyleProp, type TextProps, type TextStyle } from 'react-native';
import { useTokens } from '../../theme';
import { splitSearchHighlight } from '../../../../packages/search-contract/src/search_highlight';

/** 일치 단어를 호박색 바탕으로 표시하는 말풍선 본문. */
export function SearchMarkedText({
  text,
  query,
  style,
  numberOfLines,
  testID,
  selectable,
  lineBreakStrategyIOS,
}: {
  text: string;
  query: string;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  testID?: string;
  selectable?: boolean;
  lineBreakStrategyIOS?: TextProps['lineBreakStrategyIOS'];
}) {
  const t = useTokens();
  const parts = splitSearchHighlight(text, query);
  return (
    <Text
      testID={testID}
      style={style}
      numberOfLines={numberOfLines}
      selectable={selectable}
      lineBreakStrategyIOS={lineBreakStrategyIOS}
    >
      {parts.map((part, index) => part.match ? (
        <Text
          key={`${index}:${part.text}`}
          style={{ backgroundColor: t.colors.warningBg, color: t.colors.textPrimary }}
        >
          {part.text}
        </Text>
      ) : part.text)}
    </Text>
  );
}
