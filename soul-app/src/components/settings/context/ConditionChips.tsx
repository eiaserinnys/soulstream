import { Text, type TextProps } from 'react-native';
import type { ConditionChip } from '../../../../../packages/wire-schema/src/agent_profile_context';
import { useSettingsFormStyles } from '../SettingsFormParts';
import { useContextTranslate, WrappedText } from './contextText';

/** 조건을 번역한 칸 이름과 고정폭 값으로 한 줄에 쓴다. 번들 행, Atom 행, 조립 소스 줄이 같이 쓴다. */
export function ConditionChips({ chips, prefix, ...props }: { chips: readonly ConditionChip[]; prefix?: string } & TextProps) {
  const contextText = useContextTranslate();
  const styles = useSettingsFormStyles();
  return <WrappedText selectable {...props}>
    {prefix}
    {chips.map((chip, index) => <Text key={chip.key}>
      {index > 0 || prefix ? ' · ' : ''}{chip.labelKey ? contextText(chip.labelKey) : chip.field}{' '}<Text style={styles.identifier}>{chip.values}</Text>
    </Text>)}
  </WrappedText>;
}
