import { cardNowText as formatCardNow } from '../../../packages/soul-ui/src/cards/card-now-text';
import { translateShared } from './appI18n';

export function cardNowText(now: Parameters<typeof formatCardNow>[0] | null | undefined): string {
  return now ? formatCardNow(now, translateShared) : '';
}
