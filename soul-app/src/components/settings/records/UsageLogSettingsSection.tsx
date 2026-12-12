import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

import { clock24Options } from '../../../../../packages/i18n/src/app';
import { ApiHttpError } from '../../../api/clientCore';
import type { UiEventRow } from '../../../api/recordsSettingsEndpoints';
import { useOpenContentLink } from '../../../hooks/useOpenContentLink';
import { getAppLocale } from '../../../i18n/appI18n';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { GlassButton } from '../../GlassSurface';
import { SettingsAction, SettingsFormGroup, SettingsNotice, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsOptionRow } from '../SettingsOptionRow';
import { SettingsSection } from '../SettingsSection';
import { useSettingsWorkspace } from '../SettingsWorkspaceContext';
import { useRecordsStyles } from './recordsStyles';
import { useUsageLog, type UsageDevice } from './useUsageLog';

interface Props { flattened: boolean; serverUrl: string; active: boolean }

export function UsageLogSettingsSection(props: Props) {
  return <UsageLog key={props.serverUrl} {...props} />;
}

function UsageLog({ flattened, serverUrl, active }: Props) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const styles = useRecordsStyles();
  const workspace = useSettingsWorkspace();
  const openLink = useOpenContentLink();
  const log = useUsageLog(serverUrl, active && (workspace?.screenActive ?? true));

  const open = (target: NonNullable<UiEventRow['target']>) => {
    const go = () => void openLink(`/?${target.kind}=${encodeURIComponent(target.id)}`);
    if (workspace?.leave) workspace.leave(go); else go();
  };
  const deviceName = ({ clientKind, installId }: UsageDevice) =>
    `${translate(`admin:log.${clientKind}`, { defaultValue: clientKind })} · ${installId.slice(0, 8)}`;
  const options = [
    { id: '', label: translate('admin:log.all') },
    ...log.installs.map(install => ({ id: install.installId, label: `${deviceName(install)} (${install.eventCount})` })),
  ];
  const chosen = log.device;
  if (chosen && !options.some(option => option.id === chosen.installId)) options.push({ id: chosen.installId, label: deviceName(chosen) });
  const failureText = (cause: unknown) => cause instanceof ApiHttpError
    ? translate('admin:log.requestError', { status: cause.status })
    : cause instanceof Error ? cause.message : String(cause);
  const alert = (cause: unknown) => <Text accessibilityRole="alert" selectable style={form.errorHelp}>{failureText(cause)}</Text>;
  const { page } = log;

  return <View testID="usage-log-screen">
    <SettingsSection id="usage-log" title={translate('settings:tabs.usage_log.label')} flattened={flattened} fullWidthChildIndexes={[0]}>
      <SettingsFormGroup>
        <View testID="usage-log-head" style={styles.block}>
          <View style={styles.line}>
            <DayButton testID="usage-log-previous" glyph="‹" label={translate('app-settings:recordsSettings.previousDay')} onPress={() => log.move(-1)} />
            <Text testID="usage-log-date" numberOfLines={1} style={[form.body, styles.date]}>
              {new Intl.DateTimeFormat(getAppLocale(), { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' }).format(log.day)}
            </Text>
            <DayButton testID="usage-log-next" glyph="›" label={translate('app-settings:recordsSettings.nextDay')} blocked={log.isToday} onPress={() => log.move(1)} />
          </View>
          <View style={styles.line}>
            <Text style={styles.meta}>{translate('admin:log.device')}</Text>
            <View testID="usage-log-device" style={styles.grow}>
              <SettingsOptionRow pickerMode="picker" truncateSelected label={translate('admin:log.device')} selected={chosen?.installId ?? ''} options={options}
                emptyLabel={translate('admin:log.all')} onSelect={id => log.setDevice(log.installs.find(install => install.installId === id) ?? null)} />
            </View>
            <RefreshButton label={translate('admin:log.refresh')} busy={log.loading} onPress={log.reload} />
          </View>
        </View>
        {log.failure ? <View testID="usage-log-error" style={styles.block}>
          {alert(log.failure.cause)}
          <View style={styles.line}><SettingsAction testID="usage-log-retry" label={translate('ui:common.retry')} busy={log.loading} onPress={log.reload} /></View>
        </View> : null}
        {page ? page.events.length ? <View testID="usage-log-rows">
          {page.events.map((event, index) => <LogRow key={event.eventId} event={event} onOpen={open} last={index === page.events.length - 1} />)}
        </View> : <SettingsNotice text={translate('admin:log.empty')} />
          : log.failure ? null : <FrameLoading testID="usage-log-loading" inline style={styles.loading} text={translate('admin:log.loading')} />}
        {page?.nextCursor ? <View style={styles.block}>
          {log.moreFailure ? alert(log.moreFailure.cause) : null}
          <View style={styles.line}><SettingsAction testID="usage-log-more" label={translate('admin:log.loadMore')} busy={log.loadingMore} onPress={() => void log.loadMore()} /></View>
        </View> : null}
        <Text testID="usage-log-retention" style={styles.meta}>{translate('admin:log.retention')}</Text>
      </SettingsFormGroup>
    </SettingsSection>
  </View>;
}

/** 세션 통계의 날짜 줄과 같은 원형 단추. 막힌 동안에도 단추를 끄지 않아 초점이 남는다. */
function DayButton({ testID, glyph, label, blocked = false, onPress }: { testID: string; glyph: string; label: string; blocked?: boolean; onPress(): void }) {
  const t = useTokens();
  const button = useRef<View>(null);
  // 막힌 동안 단추를 끄면 웹에서 초점이 BODY로 빠진다. 속성만 직접 달고 처리 중 표시는 뗀다.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = button.current as unknown as Element | null;
    if (blocked) { node?.setAttribute('aria-disabled', 'true'); node?.removeAttribute('aria-busy'); } else node?.removeAttribute('aria-disabled');
  }, [blocked]);
  return <GlassButton buttonRef={button} testID={testID} iconOnly variant="plain" borderRadius={t.foundation.radius.capsule} accessibilityLabel={label} busy={blocked} onPress={onPress}>
    <Text style={{ ...t.foundation.typography.section, color: t.colors.accent }}>{glyph}</Text>
  </GlassButton>;
}

/** 「더 보기」와 같은 글자 단추 꼴에 기기 고르기 칸과 같은 높이 계약을 입힌다. 진행 중에도 글자 폭을 지킨다. */
function RefreshButton({ label, busy, onPress }: { label: string; busy: boolean; onPress(): void }) {
  const t = useTokens();
  const form = useSettingsFormStyles();
  return <GlassButton testID="usage-log-refresh" variant="plain" borderRadius={t.radius.capsule} padding={{ horizontal: t.spacing.md }}
    contentStyle={{ borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border }} accessibilityLabel={label} busy={busy} onPress={onPress}>
    <Text style={[form.actionText, busy && form.actionTextBusy]}>{label}</Text>
    {busy ? <ActivityIndicator size="small" color={t.colors.accent} style={{ position: 'absolute' }} /> : null}
  </GlassButton>;
}

/** 시각과 사건, 그 아래 기기·진입·대상, 값이 있을 때만 세부. 세션과 폴더 대상만 눌린다. */
function LogRow({ event, onOpen, last }: { event: UiEventRow; onOpen(target: NonNullable<UiEventRow['target']>): void; last: boolean }) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const styles = useRecordsStyles();
  const { target } = event;
  const navigable = target?.kind === 'session' || target?.kind === 'folder';
  const at = new Date(event.occurredAt);
  const time = Number.isNaN(at.getTime()) ? event.occurredAt : at.toLocaleTimeString(getAppLocale(), { ...clock24Options, second: '2-digit' });
  const where = [translate(`admin:log.${event.clientKind}`, { defaultValue: event.clientKind }), event.entry].filter(Boolean).join(' · ');
  const details = Object.entries(event.attrs ?? {}).map(([name, value]) => `${name}=${String(value)}`).join(' ');
  const selectable = !navigable;
  const body = <View style={styles.grow}>
    <Text selectable={selectable} style={form.body}><Text style={styles.time}>{time}</Text>{'  '}{translate(`admin:log.${event.type}`, { defaultValue: event.type })}</Text>
    <Text selectable={selectable} style={styles.meta}>
      {target ? `${where} · ` : where}{target ? <Text style={styles.identifier}>{target.kind}:{target.id.slice(0, 8)}</Text> : null}
    </Text>
    {details ? <Text selectable={selectable} style={styles.meta}>{details}</Text> : null}
  </View>;
  const testID = `usage-log-row-${event.eventId}`;
  if (!navigable) return <View testID={testID} style={[styles.logRow, last && styles.lastRow]}>{body}</View>;
  return <TouchableOpacity testID={testID} accessibilityRole="button" style={[styles.logRow, last && styles.lastRow]} onPress={() => onOpen(target!)}>
    {body}<Text style={form.disclosure}>›</Text>
  </TouchableOpacity>;
}
