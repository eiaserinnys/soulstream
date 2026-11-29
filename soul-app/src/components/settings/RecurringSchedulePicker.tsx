import { useTranslation } from 'react-i18next';
import { translate } from '../../i18n/appI18n';
import { useMemo } from 'react';
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useTokens, type DesignTokens } from '../../theme';
import type { RecurringScheduleDraft, RecurringScheduleMode } from '../../../../packages/soul-ui/src/lib/recurring-schedule';

const MODES: Array<{ id: RecurringScheduleMode; label: string }> = [
  { id: 'daily', get label() { return translate('jobs:schedule.daily'); } },
  { id: 'weekdays', get label() { return translate('jobs:schedule.weekdays'); } },
  { id: 'weekly', get label() { return translate('jobs:schedule.weekly'); } },
  { id: 'monthly', get label() { return translate('jobs:schedule.monthly'); } },
  { id: 'advanced', get label() { return translate('jobs:schedule.advanced'); } },
];
const WEEKDAYS = () => [translate('app-settings:recurringSchedulePicker.sun'), translate('app-settings:recurringSchedulePicker.mon'), translate('app-settings:recurringSchedulePicker.tue'), translate('app-settings:recurringSchedulePicker.wed'), translate('app-settings:recurringSchedulePicker.thu'), translate('app-settings:recurringSchedulePicker.fri'), translate('app-settings:recurringSchedulePicker.sat')];

export function RecurringSchedulePicker({
  value,
  onChange,
}: {
  value: RecurringScheduleDraft;
  onChange(value: RecurringScheduleDraft): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const patch = (next: Partial<RecurringScheduleDraft>) => onChange({ ...value, ...next });
  const updateTime = (index: number, time: string) => patch({
    times: value.times.map((current, currentIndex) => currentIndex === index ? time : current),
  });
  return <View testID="recurring-schedule-picker" style={styles.block}>
    <Text style={styles.label}>{translate('jobs:schedule.repeat')}</Text>
    <ChoiceRow
      selected={value.mode}
      options={MODES}
      onSelect={(mode) => patch({ mode: mode as RecurringScheduleMode })}
      testIDPrefix="recurring-schedule-mode"
    />
    {value.mode === 'advanced' ? <View style={styles.block}>
      <Text style={styles.label}>{translate('jobs:schedule.editCron')}</Text>
      <TextInput
        testID="recurring-schedule-advanced-cron"
        accessibilityLabel={translate('jobs:schedule.advanced')}
        style={[styles.input, styles.multiline]}
        value={value.advancedExpressions}
        multiline
        onChangeText={(advancedExpressions) => patch({ advancedExpressions })}
        placeholder="0 9 * * 1-5"
        placeholderTextColor={t.colors.textPlaceholder}
      />
      <Text style={styles.help}>{translate('jobs:schedule.cronHelp')}</Text>
    </View> : <>
      <Text style={styles.label}>{translate('jobs:schedule.runTime')}</Text>
      {value.times.map((time, index) => <View key={`time-${index}`} style={styles.timeRow}>
        <TextInput
          testID={`recurring-schedule-time-${index}`}
          accessibilityLabel={translate('app-settings:recurringSchedulePicker.runTimeValue1', { value1: index + 1 })}
          style={[styles.input, styles.timeInput]}
          value={time}
          onChangeText={(next) => updateTime(index, next)}
          placeholder="09:00"
          placeholderTextColor={t.colors.textPlaceholder}
        />
        {value.times.length > 1 ? <ChoiceButton label={translate('ui:common.delete')} onPress={() => patch({
          times: value.times.filter((_, currentIndex) => currentIndex !== index),
        })} /> : null}
      </View>)}
      <ChoiceButton
        label={translate('jobs:schedule.addTime')}
        onPress={() => patch({ times: [...value.times, '12:00'] })}
        testID="recurring-schedule-add-time"
      />
      {value.mode === 'weekly' ? <View style={styles.block}>
        <Text style={styles.label}>{translate('jobs:schedule.daysOfWeek')}</Text>
        <ChoiceRow
          selected={null}
          options={WEEKDAYS().map((label, day) => ({ id: String(day), label }))}
          onSelect={(selectedDay) => {
            const day = Number(selectedDay);
            patch({ weekdays: value.weekdays.includes(day)
              ? value.weekdays.filter((current) => current !== day)
              : [...value.weekdays, day] });
          }}
          selectedMany={new Set(value.weekdays.map(String))}
          testIDPrefix="recurring-schedule-weekday"
        />
      </View> : null}
      {value.mode === 'monthly' ? <View style={styles.block}>
        <Text style={styles.label}>{translate('jobs:schedule.monthly')}</Text>
        <ChoiceRow
          selected={null}
          options={Array.from({ length: 31 }, (_, index) => ({ id: String(index + 1), label: String(index + 1) }))}
          onSelect={(selectedDay) => {
            const day = Number(selectedDay);
            patch({ monthDays: value.monthDays.includes(day)
              ? value.monthDays.filter((current) => current !== day)
              : [...value.monthDays, day] });
          }}
          selectedMany={new Set(value.monthDays.map(String))}
          grid
          testIDPrefix="recurring-schedule-month-day"
        />
      </View> : null}
    </>}
  </View>;
}

function ChoiceRow({
  selected,
  selectedMany,
  options,
  onSelect,
  testIDPrefix,
  grid = false,
}: {
  selected: string | null;
  selectedMany?: ReadonlySet<string>;
  options: Array<{ id: string; label: string }>;
  onSelect(value: string): void;
  testIDPrefix: string;
  grid?: boolean;
}) {
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const renderOption = (option: { id: string; label: string }) => {
    const active = selected === option.id || selectedMany?.has(option.id) === true;
    return <TouchableOpacity
      key={option.id}
      testID={`${testIDPrefix}-${option.id}`}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={[styles.option, grid && styles.gridOption, grid && { flex: 1, minWidth: 0, paddingHorizontal: 0 }, active && styles.optionSelected]}
      onPress={() => onSelect(option.id)}
    ><Text style={[styles.optionText, active && styles.optionTextSelected]}>{option.label}</Text></TouchableOpacity>;
  };
  if (grid) return <View testID="recurring-month-grid" style={{ gap: t.spacing.xs }}>{Array.from({ length: Math.ceil(options.length / 7) }, (_, row) => <View key={row} style={{ flexDirection: 'row' }}>{Array.from({ length: 7 }, (_, column) => {
    const option = options[row * 7 + column];
    return option ? renderOption(option) : <View key={`empty-${column}`} style={{ flex: 1 }}/>;
  })}</View>)}</View>;
  return <View style={styles.options}>{options.map(renderOption)}</View>;
}

function ChoiceButton({ label, onPress, testID }: { label: string; onPress(): void; testID?: string }) {
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  return <TouchableOpacity testID={testID} accessibilityRole="button" style={styles.addButton} onPress={onPress}>
    <Text style={styles.optionText}>{label}</Text>
  </TouchableOpacity>;
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    block: { gap: t.spacing.xs },
    label: { ...t.foundation.typography.body, color: t.colors.textSecondary, marginTop: t.spacing.xs },
    help: { ...t.foundation.typography.body, color: t.colors.textMuted },
    input: {
      minHeight: t.hitTarget.min,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.colors.border,
      borderRadius: t.radius.floor,
      color: t.colors.textPrimary,
      paddingHorizontal: t.spacing.sm,
      paddingVertical: t.spacing.sm,
      ...t.foundation.typography.body,
    },
    multiline: { minHeight: 92, textAlignVertical: 'top' },
    timeRow: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.xs },
    timeInput: { flex: 1 },
    options: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.xs },
    option: {
      minHeight: t.hitTarget.min,
      minWidth: t.hitTarget.min,
      justifyContent: 'center',
      alignItems: 'center',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.colors.border,
      borderRadius: t.radius.capsule,
      paddingHorizontal: t.spacing.sm,
      paddingVertical: t.spacing.xs,
    },
    // 달력 날짜 칸은 원형에 가까운 고정 곡률을 그대로 쓴다.
    gridOption: { borderRadius: t.radius.floor },
    optionSelected: { borderColor: t.colors.accent, backgroundColor: t.colors.accentTint },
    optionText: { ...t.foundation.typography.body, color: t.colors.textSecondary },
    optionTextSelected: { color: t.colors.textPrimary, fontWeight: '700' },
    addButton: {
      alignSelf: 'flex-start',
      minHeight: t.hitTarget.min,
      minWidth: t.hitTarget.min,
      justifyContent: 'center',
      alignItems: 'center',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.colors.border,
      borderRadius: t.radius.capsule,
      paddingHorizontal: t.spacing.sm,
      paddingVertical: t.spacing.xs,
    },
  });
}
