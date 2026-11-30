import { clock24Options } from '../../../packages/i18n/src/languages';
import type { CardCheckItem } from '../api/cardTypes';
import type { CardItemDisplay } from '../../../packages/wire-schema/src/card_item_display';
import type { ColorScheme } from '../theme/colors';
import { getAppLocale, translate } from '../i18n/appI18n';

export const EMPTY_PENDING_ITEM_CONFIRMATIONS: Record<number, { confirmed: boolean; requestId: string }> = {};

export function summarizeCardItems(
  items: readonly CardCheckItem[] = [],
  pending: Readonly<Record<number, { confirmed: boolean; requestId: string }>> = EMPTY_PENDING_ITEM_CONFIRMATIONS,
) {
  const isConfirmed = (item: CardCheckItem) => pending[item.id]?.confirmed ?? item.display === 'confirmed';
  return {
    total: items.length,
    confirmed: items.filter(isConfirmed).length,
    unconfirmed: items.filter((item) => !isConfirmed(item) && item.display !== 'dropped'),
    needsReview: items.filter((item) => !isConfirmed(item) && (item.display === 'reported' || item.display === 'changed')).length,
  };
}

export function cardItemDisplayColor(display: CardItemDisplay, colors: ColorScheme): string {
  switch (display) {
    case 'doing': return colors.statusRunning;
    case 'reported': return colors.statusCompleted;
    case 'changed': return colors.warning;
    case 'fix': return colors.statusError;
    default: return colors.statusIdle;
  }
}

export function formatCardTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString(getAppLocale(), clock24Options);
}

export function cardItemTargetText(id: number, title?: string): string {
  return title ? translate('app-cards:item.target', { id, title }) : translate('app-cards:item.targetUntitled', { id });
}

export function cardProgressText(summary: ReturnType<typeof summarizeCardItems>): string {
  return [summary.needsReview ? translate('cards:toReviewCount', { count: summary.needsReview }) : '',
    summary.confirmed ? translate('cards:confirmedCount', { count: summary.confirmed }) : ''].filter(Boolean).join(', ');
}

export function cardAskPreview(needsReview: number, ask?: string | null): string {
  return [needsReview ? translate('cards:toReviewCount', { count: needsReview }) : '', ask || ''].filter(Boolean).join(', ');
}
