import { useMemo, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { CardCheckItem } from '../../api/cardTypes';
import { createApiClient } from '../../api/client';
import { useOpenContentLink } from '../../hooks/useOpenContentLink';
import { attachmentLinkView, scopedAttachmentUrl } from '../../lib/attachment-link-view';
import { toCardAttachmentView, type AttachmentView } from '../../lib/attachment-view';
import { cardImageSource } from '../../lib/card-image-source';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useTokens } from '../../theme';
import { AttachmentImage } from '../AttachmentImage';
import { AttachmentPreviewModal } from '../AttachmentPreviewModal';
import { CompactTouchTarget } from '../CompactTouchTarget';

export function CardEvidence({ cardId, item, onTargetItem }: { cardId: string; item: CardCheckItem; onTargetItem(item: CardCheckItem): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const jwt = useAuthStore(state => state.jwt);
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl, { authToken: jwt }) : null, [serverUrl, jwt]);
  const openLink = useOpenContentLink({ type: 'card', id: cardId });
  const [selected, setSelected] = useState<number | null>(null);
  const restore = useRef<(() => void) | undefined>(undefined);
  const images = item.evidence.filter(evidence => evidence.type === 'image');
  const links = item.evidence.filter(evidence => evidence.type === 'link');
  const ordered = [...images, ...links];
  const entries = ordered.map(evidence => {
    if (!('attachment_id' in evidence)) return attachmentLinkView({ href: evidence.url, label: evidence.label }, { serverUrl, jwt, api, readContext: { type: 'card', id: cardId } });
    const view = toCardAttachmentView(evidence);
    return evidence.read_context.id === cardId ? view : { ...view, readContext: { type: 'card' as const, id: cardId }, source: { kind: 'unavailable' as const, availability: 'unavailable' as const } };
  });
  const attachments = entries.filter((entry): entry is AttachmentView => entry !== null);
  const open = (index: number, restoreFocus?: () => void) => {
    const entry = entries[index], evidence = ordered[index];
    if (entry) { restore.current = restoreFocus; setSelected(attachments.indexOf(entry)); }
    else if (!('attachment_id' in evidence)) void openLink(evidence.url, evidence.label);
  };
  const sources = images.map((image, index) => {
    const entry = entries[index];
    return cardImageSource(entry?.source.kind === 'ready' ? entry.source.previewUrl ?? entry.source.originalUrl
      : scopedAttachmentUrl(image.url, serverUrl, { type: 'card', id: cardId }), serverUrl, jwt);
  });
  return <View testID={`card-evidence-item-${item.id}`} style={{ gap: t.uiSpacing.xs, maxWidth: t.hitTarget.min * 5 }}>
    <Text testID={`card-evidence-caption-${item.id}`} numberOfLines={2} style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>{item.id} {item.title}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.uiSpacing.xs }}>{images.map((image, index) => <AttachmentImage key={`${image.url}-${index}`} source={sources[index]} sources={sources} index={index} variant="cardCheckItem"
      accessibilityLabel={image.label} onOpen={entries[index] ? focus => open(index, focus) : undefined}
      unavailableMessage={!entries[index]?.loadMetadata && entries[index]?.source.kind === 'unavailable' ? translate(entries[index]?.source.availability === 'missing' ? 'ui:attachment.missing' : 'ui:attachment.loadFailed') : undefined} />)}</View>
    {links.map((link, index) => <CompactTouchTarget key={`${link.url}-${index}`} frameStyle={{ alignSelf: 'flex-start', alignItems: 'flex-start' }} accessibilityRole="link" accessibilityLabel={link.label || link.url} onPress={() => open(images.length + index)}>
      <Text numberOfLines={1} style={{ ...t.foundation.typography.body, color: t.colors.link }}>{link.label || link.url}</Text>
    </CompactTouchTarget>)}
    <CompactTouchTarget frameStyle={{ alignSelf: 'flex-start', alignItems: 'flex-start' }} accessibilityRole="button" accessibilityLabel={`${item.id} ${item.title} ${translate('cards:requestFix')}`} onPress={() => onTargetItem(item)}>
      <Text style={{ ...t.foundation.typography.body, color: t.colors.link }}>{translate('cards:requestFix')}</Text>
    </CompactTouchTarget>
    {selected !== null ? <AttachmentPreviewModal item={attachments[selected]} items={attachments} initialIndex={selected} onClose={() => { setSelected(null); restore.current?.(); }} /> : null}
  </View>;
}
