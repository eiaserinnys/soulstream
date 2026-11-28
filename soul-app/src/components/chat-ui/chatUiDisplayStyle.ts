import { createContext, useContext } from 'react';
import { StyleSheet, type TextStyle } from 'react-native';
import { DISPLAY_WIDTH, type Tone } from '@soulstream/chat-ui';
import { useTokens, type DesignTokens } from '../../theme';

export type ChatUiPresentation = 'default' | 'manuscript';

/** RN web reports onLayout widths as whole pixels rounded down, so a box sized to a measured text gets one spare pixel. */
export const boxWidthFor = (measured: number) => Math.ceil(measured) + 1;

export const ChatUiWidthContext = createContext<number | null>(null);
/** Measured answer width; null until the first layout, which renders the narrow arrangement. */
export function useChatUiWidth() {
  const width = useContext(ChatUiWidthContext);
  const atLeast = (limit: number) => width !== null && width >= limit;
  return {
    width,
    statsFourAcross: atLeast(DISPLAY_WIDTH.statsFourAcross),
    statsThreeAcross: atLeast(DISPLAY_WIDTH.statsThreeAcross),
    chartMiddleTime: atLeast(DISPLAY_WIDTH.chartMiddleTime),
    compareSideBySide: atLeast(DISPLAY_WIDTH.compareSideBySide),
    flowUntransposed: atLeast(DISPLAY_WIDTH.flowUntransposed),
  };
}

export function useChatUiText(presentation: ChatUiPresentation) {
  const t = useTokens();
  const body: TextStyle = { fontSize: t.chatFontSize.body, lineHeight: t.chatFontSize.body * (presentation === 'manuscript' ? 1.6 : t.lineHeightRatio), color: t.colors.textPrimary };
  const meta: TextStyle = { fontSize: t.chatFontSize.meta, lineHeight: t.chatFontSize.meta * t.lineHeightRatio, color: t.colors.textSecondary };
  return {
    body,
    meta,
    label: { ...meta, fontWeight: '600' } as TextStyle,
    value: { ...t.foundation.typography.navigation, color: t.colors.textPrimary, fontVariant: ['tabular-nums'] } as TextStyle,
  };
}

export function useDisplayFrame(presentation: ChatUiPresentation) {
  const t = useTokens();
  const panel = presentation === 'manuscript' ? t.persistentSession.panel : t.colors.surface;
  const line = presentation === 'manuscript' ? t.persistentSession.line : t.colors.border;
  return {
    panel,
    line,
    frame: { backgroundColor: panel, borderColor: line, borderWidth: StyleSheet.hairlineWidth, borderRadius: t.radius.floor, overflow: 'hidden' as const },
  };
}

export function toneColors(t: DesignTokens, tone: Tone | undefined): { text: string; fill: string } {
  switch (tone) {
    case 'good': return { text: t.colors.success, fill: t.colors.success };
    case 'warn': return { text: t.colors.warningText, fill: t.colors.warning };
    case 'bad': return { text: t.colors.errorText, fill: t.colors.error };
    case 'info': return { text: t.colors.accent, fill: t.colors.accent };
    default: return { text: t.colors.textSecondary, fill: t.colors.textTertiary };
  }
}

export function seriesColor(t: DesignTokens, index: number): string {
  return [t.colors.accent, t.colors.fileRead, t.colors.codeText, t.colors.textTertiary][index] ?? t.colors.textTertiary;
}

/** Mixes two #rrggbb colors like CSS color-mix(in srgb, tone weight, base). */
export function mixColor(tone: string, base: string, weight: number): string {
  const channels = (hex: string) => [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
  const a = channels(tone), b = channels(base);
  return `#${a.map((value, i) => Math.round(value * weight + b[i]! * (1 - weight)).toString(16).padStart(2, '0')).join('')}`;
}
