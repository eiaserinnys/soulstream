import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { OverrideField } from '../../../../../packages/wire-schema/src/agent_profile';
import { OVERRIDE_LABEL_KEYS } from '../../../../../packages/wire-schema/src/agent_profile_overrides';
import { useTokens } from '../../../theme';
import { DisclosureIcon } from '../../DisclosureIcon';
import { useContextTranslate } from '../context/contextText';
import { useSettingsReveal } from '../SettingsPageScroll';
import { AgentOverrideRows } from './AgentOverrideRows';
import { focusElement } from './agentParts';
import type { AgentScopes } from './useAgentScopes';

/** 덮어쓸 수 있는 칸 하나: 이름표 줄에 놓을 범위 알약을 만들어 주고, 알약을 펼치면 아래에 노드별 줄을 둔다. */
export function AgentScopedField({ field, scopes, children }: {
  field: OverrideField;
  scopes: AgentScopes;
  children(pill: ReactNode): ReactNode;
}) {
  const { t: translate } = useTranslation();
  const text = useContextTranslate();
  const t = useTokens();
  const reveal = useSettingsReveal();
  const frame = useRef<View>(null);
  const pill = useRef<View>(null);
  const label = text(OVERRIDE_LABEL_KEYS[field]);
  const expanded = scopes.openFields.has(field);
  const count = scopes.overriddenNodes(field);
  const state = count ? translate('agents:scope.differs', { count }) : translate('agents:scope.same');

  useEffect(() => {
    if (scopes.revealField !== field) return undefined;
    const timer = setTimeout(() => {
      scopes.clearReveal();
      if (frame.current) reveal(frame.current);
      focusElement(pill);
    }, 60);
    return () => clearTimeout(timer);
  }, [scopes.revealField]);

  return <View ref={frame} testID={`agent-scope-field-${field}`} collapsable={false} style={{ gap: t.spacing.sm }}>
    {children(<TouchableOpacity ref={pill} testID={`agent-scope-${field}`} accessibilityRole="button" accessibilityLabel={`${label}: ${state}`}
      accessibilityState={{ expanded }} aria-expanded={expanded} onPress={() => scopes.toggle(field)}
      style={{ minHeight: t.hitTarget.min, minWidth: t.hitTarget.min, justifyContent: 'center', flexShrink: 0 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.xs, paddingHorizontal: t.spacing.sm, paddingVertical: t.spacing.xxs,
        borderRadius: t.radius.capsule, borderWidth: StyleSheet.hairlineWidth,
        borderColor: count ? t.colors.accent : t.colors.border, backgroundColor: count ? t.colors.accentTint : t.colors.surfaceMuted }}>
        <DisclosureIcon expanded={expanded}/>
        <Text numberOfLines={1} style={[t.foundation.typography.meta, { color: count ? t.colors.textPrimary : t.colors.textSecondary }]}>{state}</Text>
      </View>
    </TouchableOpacity>)}
    {expanded ? <AgentOverrideRows field={field} label={label} scopes={scopes}/> : null}
  </View>;
}
