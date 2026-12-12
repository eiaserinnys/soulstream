import { Text, type StyleProp, type TextStyle } from 'react-native';
import { useTokens } from '../../theme';

export function highlightParts(
  text: string,
  query: string,
): Array<{ text: string; highlighted: boolean }> {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [{ text, highlighted: false }];
  const lower = text.toLocaleLowerCase();
  const result: Array<{ text: string; highlighted: boolean }> = [];
  let cursor = 0;
  while (cursor < text.length) {
    const index = lower.indexOf(needle, cursor);
    if (index < 0) {
      result.push({ text: text.slice(cursor), highlighted: false });
      break;
    }
    if (index > cursor) {
      result.push({ text: text.slice(cursor, index), highlighted: false });
    }
    result.push({
      text: text.slice(index, index + needle.length),
      highlighted: true,
    });
    cursor = index + needle.length;
  }
  return result.length > 0 ? result : [{ text, highlighted: false }];
}

/** 일치 단어를 호박색 바탕으로 표시하는 말풍선 본문. */
export function SearchMarkedText({
  text,
  query,
  style,
  numberOfLines,
  testID,
}: {
  text: string;
  query: string;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  testID?: string;
}) {
  const t = useTokens();
  const parts = highlightParts(text, query);
  return (
    <Text testID={testID} style={style} numberOfLines={numberOfLines}>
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
