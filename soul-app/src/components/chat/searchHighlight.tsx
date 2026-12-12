import { Text, type StyleProp, type TextStyle } from 'react-native';
import { useTokens } from '../../theme';
import { highlightParts } from '../search/SearchResultMessageRow';

/** 일치 단어를 호박색 바탕으로 표시하는 말풍선 본문. */
export function SearchMarkedText({
  text,
  query,
  style,
  numberOfLines,
  testID,
  selectable,
}: {
  text: string;
  query: string;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  testID?: string;
  selectable?: boolean;
}) {
  const t = useTokens();
  const parts = highlightParts(text, query);
  return (
    <Text testID={testID} style={style} numberOfLines={numberOfLines} selectable={selectable}>
      {parts.map((part, index) => part.highlighted ? (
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
