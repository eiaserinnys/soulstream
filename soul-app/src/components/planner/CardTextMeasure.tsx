import { useEffect, useRef } from 'react';
import { Platform, Text, View, type NativeSyntheticEvent, type TextLayoutEventData } from 'react-native';
import { useTokens } from '../../theme';
import { parseCardRequest } from '../../lib/card-attachments';
import { useSettingsStore } from '../../store/settingsStore';
import { cardPreviewText } from './cardPreviewText';

export function CardTextMeasure({ text, onOverflow, paused = false, keepWidth = false, collapseBlankLines = false }: {
  text: string; onOverflow(value: boolean): void; paused?: boolean; keepWidth?: boolean; collapseBlankLines?: boolean;
}) {
  const t = useTokens();
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const body = cardPreviewText(parseCardRequest(text, serverUrl).text, collapseBlankLines);
  const ref = useRef<Text>(null);
  const lineHeight = t.chatFontSize.body * t.lineHeightRatio;
  useEffect(() => {
    if (Platform.OS !== 'web' || paused) return;
    const element = ref.current as unknown as HTMLElement | null;
    if (!element) return;
    const measure = () => onOverflow(element.getBoundingClientRect().height > lineHeight * 3 + 1);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [body, lineHeight, onOverflow, paused]);
  const onTextLayout = (event: NativeSyntheticEvent<TextLayoutEventData>) => { if (!paused) onOverflow(event.nativeEvent.lines.length > 3); };
  const hidden = { opacity: 0, fontSize: t.chatFontSize.body, lineHeight };
  return <>
    {keepWidth ? <View testID="card-text-width" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none"
      style={{ height: 0, overflow: 'hidden' }}><Text selectable={false} style={hidden}>{body}</Text></View> : null}
    <Text ref={ref} testID="card-text-measure" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      pointerEvents="none" onTextLayout={onTextLayout} style={{ position: 'absolute', left: 0, right: 0, ...hidden }}>{body}</Text>
  </>;
}
