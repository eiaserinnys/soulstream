import { translate } from '../i18n/appI18n';
import { railCapsuleLength, RAIL_CAPSULE_WIDTH } from '../components/navigation/RailCapsule';
import { showAppContextMenu } from '../components/menus/AppContextMenu';
import type { PhoneRailAction } from './phoneRailActions';

export function duoRailLayout({ exit, screen, nav, rare, menu, length, statusReserve, endReserve, keyboardOverlap, tokens, allowCompact = true }: {
  exit: PhoneRailAction | null; screen: PhoneRailAction[]; nav: PhoneRailAction[]; rare: PhoneRailAction[];
  menu: PhoneRailAction | null; length: number; statusReserve: number; endReserve: number; keyboardOverlap: number; allowCompact?: boolean;
  tokens: { spacingXs: number; uiSpacingXs: number; uiSpacingSm: number; hitTargetMin: number };
}) {
  const screenOrder = (item: PhoneRailAction) => item.kind === 'status' ? 0 : item.kind === 'view' ? 2 : 1;
  const orderedScreen = [...screen].sort((a, b) => screenOrder(a) - screenOrder(b));
  const original = [...orderedScreen, ...nav];
  const regularNeed = railCapsuleLength(screen.length + (menu || rare.length ? 1 : 0), false, tokens)
    + (screen.length + (menu || rare.length ? 1 : 0) && nav.length ? tokens.uiSpacingSm : 0)
    + railCapsuleLength(nav.length, false, tokens);
  const regularAvailable = length - endReserve - statusReserve - (exit ? RAIL_CAPSULE_WIDTH + tokens.uiSpacingSm : 0);
  const compact = allowCompact && (length < 500 || regularNeed > regularAvailable);
  const gap = compact ? tokens.uiSpacingXs : tokens.uiSpacingSm;
  const visibleScreen = [...orderedScreen];
  const visibleNav = keyboardOverlap > 0 ? [] : [...nav];
  const folded: PhoneRailAction[] = [];
  const available = length - Math.max(endReserve, keyboardOverlap) - statusReserve - (exit ? RAIL_CAPSULE_WIDTH + gap : 0);
  const need = () => {
    const screenCount = visibleScreen.length + (menu || rare.length || folded.length ? 1 : 0);
    return railCapsuleLength(screenCount, compact, tokens)
      + (screenCount && visibleNav.length ? gap : 0) + railCapsuleLength(visibleNav.length, compact, tokens);
  };
  const priority = (item: PhoneRailAction, index: number) => {
    switch (item.kind) {
      case 'status': return 0;
      case 'settings': return 2;
      case 'nav': return 3 + (visibleNav.length - index) / 100;
      case 'view': return 4 + (item.badgeCount || item.dot ? 1 : 0);
      default: return 1;
    }
  };
  while (need() > available) {
    const candidates = [...visibleScreen.map((item, index) => ({ item, index, list: visibleScreen })),
      ...visibleNav.map((item, index) => ({ item, index, list: visibleNav }))]
      .filter(({ item }) => item.kind !== 'exit' && item.kind !== 'menu');
    candidates.sort((a, b) => priority(a.item, a.index) - priority(b.item, b.index));
    if (!candidates.length) break;
    const chosen = candidates[0];
    chosen.list.splice(chosen.index, 1);
    folded.push(chosen.item);
  }
  folded.sort((a, b) => original.indexOf(a) - original.indexOf(b));
  const overflow: PhoneRailAction | null = menu || rare.length || folded.length ? {
    ...(menu ?? { id: 'more', label: translate('admin:config.expand'), icon: 'ellipsis-horizontal' as const, onPress: () => {} }),
    dot: Boolean(menu?.dot || folded.some(item => item.dot || item.badgeCount)),
    onPress: () => {
      if (menu && !menu.menuItems && !folded.length && !rare.length) return menu.onPress();
      showAppContextMenu([
      ...folded.map(item => ({ key: item.id, label: item.menuLabel ?? item.label, disabled: item.disabled, onSelect: item.onPress })),
      ...(menu?.menuItems?.() ?? (menu ? [{ key: menu.id, label: menu.label, onSelect: menu.onPress }] : [])),
      ...rare.map(item => ({ key: item.id, label: item.menuLabel ?? item.label, disabled: item.disabled, onSelect: item.onPress })),
      ], menu?.menuTitle);
    },
  } : null;
  return { compact, exit, screen: overflow ? [overflow, ...visibleScreen] : visibleScreen, nav: visibleNav, folded, overflow };
}
