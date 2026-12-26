import { useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import type { CardAttachmentEvidence, CardCheckItem } from '../../api/cardTypes';
import { createApiClient } from '../../api/client';
import { useOpenContentLink } from '../../hooks/useOpenContentLink';
import { attachmentLinkView } from '../../lib/attachment-link-view';
import { toCardAttachmentView, type AttachmentView } from '../../lib/attachment-view';
import { cardImageSource } from '../../lib/card-image-source';
import { restoreAttachmentFocus } from '../../lib/attachment-focus';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useTokens } from '../../theme';
import { AttachmentPreviewModal } from '../AttachmentPreviewModal';
import { DisclosureIcon } from '../DisclosureIcon';
import { RemoteImage } from '../RemoteImage';
import { evidenceDuration, evidenceKind, evidenceSource } from './cardEvidenceMedia';

type Props = { cardId: string; items: readonly CardCheckItem[]; pendingConfirmations: Record<number, { confirmed: boolean }>; tablet: boolean };
export function CardEvidenceStrip(props: Props) {
  return <EvidenceStrip key={props.cardId} {...props} />;
}

function EvidenceStrip({ cardId, items, pendingConfirmations, tablet }: Props) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const jwt = useAuthStore(state => state.jwt);
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl, { authToken: jwt }) : null, [serverUrl, jwt]);
  const openLink = useOpenContentLink({ type: 'card', id: cardId });
  const [expanded, setExpanded] = useState(tablet);
  const [failed, setFailed] = useState<ReadonlySet<CardAttachmentEvidence>>(new Set());
  const [selected, setSelected] = useState<{ items: AttachmentView[]; index: number } | null>(null);
  const trigger = useRef<any>(null);
  const triggers = useRef<Record<string, any>>({});
  const [width, setWidth] = useState(0);
  const [headWidths, setHeadWidths] = useState({ title: 0, counts: 0, action: 0 });
  const [viewport, setViewport] = useState(0);
  const [content, setContent] = useState(0);
  const [offset, setOffset] = useState(0);
  const shown = items.filter(item => item.display !== 'dropped');
  const confirmed = (item: CardCheckItem) => pendingConfirmations[item.id]?.confirmed ?? item.display === 'confirmed';
  const evidence = [...shown.filter(item => !confirmed(item)), ...shown.filter(confirmed)].flatMap(item => item.evidence);
  if (!evidence.length) return null;
  const media = evidence.filter(entry => evidenceSource(entry) && !failed.has(entry));
  const chips = evidence.filter(entry => !media.includes(entry));
  const counts = { image: evidence.filter(entry => evidenceKind(entry) === 'image').length,
    video: evidence.filter(entry => evidenceKind(entry) === 'video').length, link: evidence.filter(entry => evidenceKind(entry) === 'link').length };
  const stackWidth = Math.min(media.length, 3) * 26 - Math.max(0, Math.min(media.length, 3) - 1) * 8;
  const stackFits = !width || !headWidths.title || !headWidths.counts || !headWidths.action
    || headWidths.title + headWidths.counts + headWidths.action + stackWidth + t.uiSpacing.sm * 3 + t.foundation.pageInset * 2 <= width;
  const measureHead = (key: keyof typeof headWidths, value: number) => setHeadWidths(previous => previous[key] === value ? previous : { ...previous, [key]: value });
  const view = (entry: CardAttachmentEvidence, slotIndex = 0): AttachmentView | null => {
    if ('attachment_id' in entry) {
      const result = toCardAttachmentView(entry);
      const resolved: AttachmentView = entry.read_context.id === cardId ? result : {
        ...result,
        readContext: { type: 'card', id: cardId },
        source: { kind: 'unavailable', availability: 'unavailable' },
      };
      return { ...resolved, key: `${result.key}#${slotIndex}` };
    }
    const result = attachmentLinkView({ href: entry.url, label: entry.label }, { serverUrl, jwt, api, readContext: { type: 'card', id: cardId } });
    const resolved: AttachmentView | null = result ?? (entry.type === 'image' ? {
      key: entry.url,
      name: entry.label,
      mimeType: null,
      byteSize: null,
      previewKind: 'image',
      readContext: { type: 'card', id: cardId },
      source: { kind: 'ready', attachmentId: entry.url, previewUrl: entry.url, originalUrl: entry.url },
    } : null);
    return resolved ? { ...resolved, key: `${resolved.key}#${slotIndex}` } : null;
  };
  const open = (entry: CardAttachmentEvidence, list: CardAttachmentEvidence[], slotIndex: number, ref?: any) => {
    const entries: AttachmentView[] = [];
    let selectedIndex = -1;
    list.forEach((candidate, index) => {
      const resolved = view(candidate, index);
      if (!resolved) return;
      if (index === slotIndex) selectedIndex = entries.length;
      entries.push(resolved);
    });
    if (selectedIndex >= 0) {
      trigger.current = ref;
      setSelected({ items: entries, index: selectedIndex });
    } else if (!('attachment_id' in entry)) {
      void openLink(entry.url, entry.label);
    }
  };
  const markFailed = (entry: CardAttachmentEvidence) => setFailed(previous => new Set(previous).add(entry));
  const image = (entry: CardAttachmentEvidence, size: { width: number; height: number }) => <RemoteImage source={cardImageSource(evidenceSource(entry)!, serverUrl, jwt)}
    onError={() => markFailed(entry)} accessible={false} contentFit="cover" style={{ ...size, borderRadius: t.radius.floor, backgroundColor: t.colors.border }} />;
  const count = (kind: 'image' | 'video' | 'link', icon: React.ComponentProps<typeof Ionicons>['name'], key: string) => counts[kind] ?
    <View accessibilityLabel={translate(key, { count: counts[kind] })} style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xxs }}><Ionicons name={icon} size={t.iconSize.compact} color={t.colors.textSecondary} /><Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{counts[kind]}</Text></View> : null;
  return <View testID="card-evidence-strip" onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ marginHorizontal: -t.foundation.pageInset, marginBottom: t.uiSpacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.colors.border, backgroundColor: t.colors.surfaceMuted }}>
    <Pressable testID="card-evidence-head" accessibilityRole="button" accessibilityLabel={translate(expanded ? 'cards:collapse' : 'cards:expand')} accessibilityState={{ expanded }} onPress={() => { setOffset(0); setExpanded(!expanded); }}
      style={{ height: t.hitTarget.min, paddingHorizontal: t.foundation.pageInset, flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm }}>
      <Text numberOfLines={1} onLayout={event => measureHead('title', event.nativeEvent.layout.width)} style={{ ...t.foundation.typography.meta, color: t.colors.textPrimary, fontWeight: '700' }}>{translate('cards:evidenceCount', { count: evidence.length })}</Text>
      {!expanded && media.length && stackFits ? <View testID="card-evidence-stack" style={{ flexDirection: 'row' }}>{media.slice(0, 3).map((entry, index) => <View key={index} style={{ marginLeft: index ? -8 : 0, borderWidth: 1, borderColor: t.colors.surfaceMuted, borderRadius: t.radius.floor }}>{image(entry, { width: 24, height: 24 })}</View>)}</View> : null}
      <View onLayout={event => measureHead('counts', event.nativeEvent.layout.width)} style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm }}>{count('image', 'image-outline', 'cards:evidenceImages')}{count('video', 'play-outline', 'cards:evidenceVideos')}{count('link', 'link-outline', 'cards:evidenceLinks')}</View>
      <View onLayout={event => measureHead('action', event.nativeEvent.layout.width)} style={{ marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xxs, backgroundColor: t.colors.surface, borderRadius: t.foundation.radius.capsule, paddingHorizontal: t.uiSpacing.sm, paddingVertical: t.uiSpacing.xs }}><Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{translate(expanded ? 'cards:collapse' : 'cards:expand')}</Text><DisclosureIcon expanded={!expanded} size={t.iconSize.compact} color={t.colors.textSecondary} /></View>
    </Pressable>
    {expanded ? <View style={{ position: 'relative', paddingBottom: t.uiSpacing.sm }}>
      <ScrollView testID="card-evidence-row" horizontal showsHorizontalScrollIndicator={false} onLayout={event => setViewport(event.nativeEvent.layout.width)} onContentSizeChange={setContent} onScroll={event => setOffset(event.nativeEvent.contentOffset.x)} scrollEventThrottle={16} contentContainerStyle={{ paddingHorizontal: t.foundation.pageInset, gap: t.uiSpacing.sm, alignItems: 'center' }}>
        {media.map((entry, index) => {
          const kind = evidenceKind(entry), duration = 'durationMs' in entry && entry.durationMs != null ? evidenceDuration(entry.durationMs) : null;
          return <Pressable ref={node => { triggers.current[`media-${index}`] = node; }} key={`${entry.url}-${index}`} testID={`card-evidence-thumb-${entry.label}`} accessibilityRole="button" accessibilityLabel={duration ? `${entry.label} ${duration}` : entry.label} onPress={() => open(entry, media, index, triggers.current[`media-${index}`])} style={{ minWidth: t.hitTarget.min, width: kind === 'video' ? 72 : 112, height: 72, borderRadius: t.radius.floor, overflow: 'hidden' }}>
            {image(entry, { width: kind === 'video' ? 72 : 112, height: 72 })}
            {kind === 'video' ? <><View testID="card-evidence-play" style={{ position: 'absolute', top: 20, left: 20, width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(0,0,0,0.65)', alignItems: 'center', justifyContent: 'center' }}><Ionicons name="play" size={t.iconSize.standard} color="white" /></View>{duration ? <Text testID="card-evidence-duration" style={{ ...t.foundation.typography.meta, position: 'absolute', right: 2, bottom: 2, color: 'white', backgroundColor: 'rgba(0,0,0,0.7)', borderRadius: t.foundation.radius.capsule, overflow: 'hidden', paddingHorizontal: t.uiSpacing.xxs }}>{duration}</Text> : null}</> : null}
          </Pressable>;
        })}
        {chips.map((entry, index) => <Pressable ref={node => { triggers.current[`chip-${index}`] = node; }} key={`${entry.url}-${index}`} testID={`card-evidence-chip-${entry.label}`} accessibilityRole="button" accessibilityLabel={entry.label || entry.url} onPress={() => open(entry, [entry], 0, triggers.current[`chip-${index}`])}
          style={{ minHeight: t.hitTarget.min, maxWidth: 200, flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xs, paddingHorizontal: t.uiSpacing.sm, backgroundColor: t.colors.surface, borderRadius: t.foundation.radius.capsule }}>
          <Ionicons name={'attachment_id' in entry ? 'document-text-outline' : 'link-outline'} size={t.iconSize.compact} color={t.colors.textSecondary} /><Text numberOfLines={1} style={{ ...t.foundation.typography.body, color: t.colors.textPrimary, flexShrink: 1 }}>{entry.label || entry.url}</Text>{!('attachment_id' in entry) ? <Ionicons name="open-outline" size={t.iconSize.compact} color={t.colors.textSecondary} /> : null}
        </Pressable>)}
      </ScrollView>
      {offset > 1 ? <LinearGradient testID="card-evidence-fade-left" pointerEvents="none" colors={[t.colors.surfaceMuted, `${t.colors.surfaceMuted}00`]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ position: 'absolute', left: 0, top: 0, bottom: t.uiSpacing.sm, width: 24 }} /> : null}
      {content > viewport + offset + 1 ? <LinearGradient testID="card-evidence-fade-right" pointerEvents="none" colors={[`${t.colors.surfaceMuted}00`, t.colors.surfaceMuted]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ position: 'absolute', right: 0, top: 0, bottom: t.uiSpacing.sm, width: 24 }} /> : null}
    </View> : null}
    {selected ? <AttachmentPreviewModal item={selected.items[selected.index]} items={selected.items} initialIndex={selected.index} onClose={() => { setSelected(null); restoreAttachmentFocus(trigger.current); }} /> : null}
  </View>;
}
