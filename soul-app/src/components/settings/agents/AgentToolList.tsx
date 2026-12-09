import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, TouchableOpacity, View } from 'react-native';
import { BUILTIN_GROUP, groupTools, toolGroupKey } from '../../../../../packages/wire-schema/src/agent_profile';
import { useTokens } from '../../../theme';
import { DisclosureIcon } from '../../DisclosureIcon';
import { GlassButton } from '../../GlassSurface';
import { SettingsAction, SettingsInput, useSettingsFormStyles } from '../SettingsFormParts';
import { focusElement, useIdentifierStyle } from './agentParts';

/** 도구 이름 목록: 찾기, 직접 입력 추가, 접두사 묶음 접기와 펼치기, 빼기. 펼친 묶음만 그린다. */
export function AgentToolList({ name, label, items, onChange }: { name: string; label: string; items: string[]; onChange(items: string[]): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState('');
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const addButton = useRef<View>(null);
  const removed = useRef(false);
  const needle = query.trim().toLocaleLowerCase();
  const groups = groupTools(needle ? items.filter(item => item.toLocaleLowerCase().includes(needle)) : items);
  const isOpen = (key: string) => !!needle || (toggled.get(key) ?? (key === BUILTIN_GROUP || groups.length === 1));
  const search = translate('agents:editor.search', { count: items.length });

  useEffect(() => {
    if (!removed.current) return;
    removed.current = false;
    focusElement(addButton);
  }, [items.length]);

  const add = () => {
    const value = adding.trim();
    if (!value) return;
    setAdding('');
    setQuery('');
    setToggled(current => new Map(current).set(toolGroupKey(value), true));
    if (!items.includes(value)) onChange([...items, value]);
  };
  const toggle = (key: string, open: boolean) => setToggled(current => new Map(current).set(key, !open));

  return <View testID={`tool-list-${name}`} style={{ gap: t.spacing.sm }}>
    <SettingsInput label="" accessibilityLabel={translate('agents:profile.toolLimit.searchIn', { list: label, count: items.length })} placeholder={search}
      value={query} onChangeText={setQuery} autoCapitalize="none" autoCorrect={false}/>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm }}>
      <View style={styles.grow}>
        <SettingsInput variant="code" label="" accessibilityLabel={translate('agents:profile.toolLimit.addInput', { list: label })} placeholder={translate('agents:profile.toolLimit.addPlaceholder')}
          value={adding} onChangeText={setAdding} onSubmitEditing={add} blurOnSubmit={false} returnKeyType="done"/>
      </View>
      <SettingsAction actionRef={addButton} testID={`tool-add-${name}`} label={translate('agents:profile.toolLimit.add')} accessibilityLabel={translate('agents:profile.toolLimit.addTo', { list: label })} onPress={add}/>
    </View>
    {groups.length === 0 && needle ? <Text style={styles.help}>{translate('agents:editor.noMatch')}</Text> : null}
    {groups.map(group => {
      const open = isOpen(group.key);
      const title = group.key === BUILTIN_GROUP ? translate('agents:profile.toolLimit.builtin') : group.key;
      return <View key={group.key || 'builtin'}>
        <TouchableOpacity testID={`tool-group-${name}-${group.key || 'builtin'}`} accessibilityRole="button" accessibilityState={{ expanded: open, disabled: !!needle }} aria-expanded={open}
          onPress={needle ? undefined : () => toggle(group.key, open)} style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm, minHeight: t.hitTarget.min }}>
          <DisclosureIcon expanded={open}/>
          <Text numberOfLines={1} style={[group.key === BUILTIN_GROUP ? styles.body : identifier, { color: t.colors.textPrimary, flexShrink: 1 }]}>{title}</Text>
          <Text style={[t.foundation.typography.meta, { color: t.colors.textMuted }]}>{group.entries.length}</Text>
        </TouchableOpacity>
        {open ? group.entries.map(entry => <View key={entry.value} style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm, paddingLeft: t.spacing.xl }}>
          <Text selectable style={[identifier, { color: t.colors.textPrimary, flex: 1, minWidth: 0 }]}>{entry.label}</Text>
          <GlassButton iconOnly size="compact" borderRadius={t.foundation.radius.capsule} accessibilityLabel={translate('agents:profile.toolLimit.remove', { item: entry.value })}
            onPress={() => { removed.current = true; onChange(items.filter(item => item !== entry.value)); }}>
            {({ contentColor }) => <Ionicons name="close" size={t.iconSize.standard} color={contentColor}/>}
          </GlassButton>
        </View>) : null}
      </View>;
    })}
  </View>;
}
