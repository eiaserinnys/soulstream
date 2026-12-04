import type { CardAttachmentEvidence } from '../../api/cardTypes';

export function evidenceKind(entry: CardAttachmentEvidence): 'image' | 'video' | 'link' {
  if (entry.type === 'image') return 'image';
  return 'descriptor' in entry && entry.descriptor.mime_type.toLowerCase().startsWith('video/') ? 'video' : 'link';
}

export function evidenceSource(entry: CardAttachmentEvidence): string | null {
  if ('availability' in entry) return null;
  if (evidenceKind(entry) === 'video') return 'posterUrl' in entry ? entry.posterUrl ?? null : null;
  return evidenceKind(entry) === 'image' ? ('previewUrl' in entry ? entry.previewUrl ?? entry.url : entry.url) : null;
}

export function evidenceDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000), hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}` : `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}
