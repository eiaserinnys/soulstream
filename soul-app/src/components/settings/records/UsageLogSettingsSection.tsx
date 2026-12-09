import { useTranslation } from 'react-i18next';
import { Text, TouchableOpacity, View } from 'react-native';

import { clock24Options } from '../../../../../packages/i18n/src/app';
import { ApiHttpError } from '../../../api/clientCore';
import type { UiEventRow } from '../../../api/recordsSettingsEndpoints';
import { useOpenContentLink } from '../../../hooks/useOpenContentLink';
import { getAppLocale } from '../../../i18n/appI18n';
import { FrameLoading } from '../../FrameLoading';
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
            <SettingsAction testID="usage-log-previous" label="‹" accessibilityLabel={translate('app-settings:recordsSettings.previousDay')} onPress={() => log.move(-1)} />
            <Text testID="usage-log-date" numberOfLines={1} style={[form.body, styles.date]}>
              {new Intl.DateTimeFormat(getAppLocale(), { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' }).format(log.day)}
            </Text>
            <SettingsAction testID="usage-log-next" label="›" accessibilityLabel={translate('app-settings:recordsSettings.nextDay')} blocked={log.isToday} onPress={() => log.move(1)} />
          </View>
          <View style={styles.line}>
            <Text style={styles.meta}>{translate('admin:log.device')}</Text>
            <View testID="usage-log-device" style={styles.grow}>
              <SettingsOptionRow pickerMode="picker" truncateSelected label={translate('admin:log.device')} selected={chosen?.installId ?? ''} options={options}
                emptyLabel={translate('admin:log.all')} onSelect={id => log.setDevice(log.installs.find(install => install.installId === id) ?? null)} />
            </View>
            <SettingsAction testID="usage-log-refresh" label={translate('admin:log.refresh')} busy={log.loading} onPress={log.reload} />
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
          <SettingsAction testID="usage-log-more" label={translate('admin:log.loadMore')} busy={log.loadingMore} onPress={() => void log.loadMore()} />
        </View> : null}
        <Text testID="usage-log-retention" style={styles.meta}>{translate('admin:log.retention')}</Text>
      </SettingsFormGroup>
    </SettingsSection>
  </View>;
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
