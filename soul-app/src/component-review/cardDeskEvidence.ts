import type { CardAttachmentEvidence, CardCheckItem } from '../api/cardTypes';

export function cardDeskEvidence(count: number, imageUrl: string, cardId: string): CardCheckItem[] {
  const video = (label: string, posterUrl: string | null, durationMs: number | null): CardAttachmentEvidence => ({
    type: 'link', label, url: `https://example.com/${label}.mp4`, attachment_id: label,
    descriptor: { name: `${label}.mp4`, mime_type: 'video/mp4', byte_size: 42, preview_kind: 'info' } as any,
    read_context: { type: 'card', id: cardId }, previewUrl: null, originalUrl: `https://example.com/${label}.mp4`, posterUrl, durationMs,
  });
  const entries: CardAttachmentEvidence[] = [
    { type: 'image', label: '화면 1', url: imageUrl },
    video('영상 1', imageUrl, 59000), video('영상 2', imageUrl, 3723000), video('영상 3', imageUrl, null),
    video('포스터 없는 영상', null, null),
    { type: 'link', label: '검수 링크', url: 'https://example.com' },
    { type: 'link', label: '검수 노트.pdf', url: 'https://example.com/note.pdf', attachment_id: 'note',
      descriptor: { name: '검수 노트.pdf', mime_type: 'application/pdf', byte_size: 42, preview_kind: 'info' } as any,
      read_context: { type: 'card', id: cardId }, previewUrl: null, originalUrl: 'https://example.com/note.pdf' },
    ...Array.from({ length: 10 }, (_, index): CardAttachmentEvidence => ({ type: 'image', label: `화면 ${index + 2}`, url: `${imageUrl}?sample=${index + 2}` })),
  ];
  return [{ id: 1, title: '증거 확인', state: 'done', result: null, evidence: entries.slice(0, count), caveat: null,
    rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: '', reportedAt: null, display: 'reported' }];
}
