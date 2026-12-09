import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Input, Switch } from '@seosoyoung/soul-ui';
import { useTranslation } from 'react-i18next';
import { formatStamp, WebhooksError, type ReactionChange, type ReactionRules, type WebhooksApi } from '../lib/webhooks-api';
import { SettingsAlert } from './config/SettingsListDetail';

function manualValue(value: string): unknown {
  try { return JSON.parse(value); }
  catch { return value; }
}

export function InboundReactionRules({ id, api }: { id: string; api: WebhooksApi }) {
  const { t, i18n } = useTranslation();
  const [rules, setRules] = useState<ReactionRules | null>(null);
  const [keys, setKeys] = useState(['', '']);
  const [values, setValues] = useState<string[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveError, setSaveError] = useState<'limit' | 'failed' | null>(null);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      const next = await api.getReactionRules(id);
      setRules(next);
      setKeys([next.keys[0] ?? '', next.keys[1] ?? '']);
    } catch {
      setLoadFailed(true);
    }
  }, [api, id]);
  useEffect(() => { void load(); }, [load]);

  async function save(change: ReactionChange) {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const next = await api.changeReactionRules(id, change);
      setRules(next);
      if ('previous_keys' in change) {
        setValues(null);
        setKeys([next.keys[0] ?? '', next.keys[1] ?? '']);
      }
      return true;
    } catch (error) {
      const atLimit = error instanceof WebhooksError && error.code === 'reaction_rule_limit';
      if (!atLimit && error instanceof WebhooksError && error.status === 409) await load();
      setSaveError(atLimit ? 'limit' : 'failed');
      return false;
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  const nextKeys = keys.filter(key => key.trim() !== '');
  const keysChanged = JSON.stringify(nextKeys) !== JSON.stringify(rules?.keys);
  const newRowsLabel = t('webhooks.inbound.rulesNewRows');
  return <section className="webhooks-records" aria-label={t('webhooks.inbound.rulesTitle')}>
    <h3 className="webhooks-records-head">{t('webhooks.inbound.rulesTitle')}</h3>
    {loadFailed ? <>
      <SettingsAlert>{t('webhooks.inbound.rulesLoadError')}</SettingsAlert>
      <Button variant="outline" onClick={() => void load()}>{t('webhooks.common.retry')}</Button>
    </> : !rules ? <div role="status" aria-label={t('webhooks.common.loading')}>
      <div className="v3-run-skeleton v3-run-skeleton--title"/>
      <div className="v3-run-skeleton v3-run-skeleton--preview"/>
    </div> : <>
      <div className="webhooks-rule-fields">
        {keys.map((key, index) => <label key={index}>
          {t('webhooks.inbound.ruleField', { number: index + 1 })}
          <Input value={key} maxLength={256} onChange={event => setKeys(current => current.map((name, i) => i === index ? event.target.value : name))}/>
        </label>)}
      </div>
      {keysChanged && <>
        {!!rules.rows.length && <p className="owned-agents-meta">{t('webhooks.inbound.rulesReset')}</p>}
        <Button variant="outline" disabled={saving || new Set(nextKeys).size !== nextKeys.length} onClick={() => void save({ keys: nextKeys, previous_keys: rules.keys, new_rows_enabled: rules.new_rows_enabled })}>{t('webhooks.inbound.rulesSaveFields')}</Button>
      </>}
      <div className="webhooks-switch">
        <div className="owned-agents-row">
          <p className="webhooks-switch-name">{newRowsLabel}</p>
          <Switch aria-label={newRowsLabel} checked={rules.new_rows_enabled} aria-disabled={saving || undefined} onCheckedChange={enabled => void save({ keys: rules.keys, new_rows_enabled: enabled })}/>
        </div>
      </div>
      {rules.rows.length === 0 && <p className="access-links-empty">{t('webhooks.inbound.rulesEmpty')}</p>}
      {rules.rows.map(row => {
        const label = row.values.map(value => typeof value === 'string' && value ? value : JSON.stringify(value)).join(' · ');
        return <div className="webhooks-switch" key={JSON.stringify(row.values)}>
          <div className="owned-agents-row webhooks-rule-row">
            <div className="webhooks-rule-copy">
              <p className="webhooks-switch-name">{label}</p>
              <p className="owned-agents-meta">{row.last_seen_at
                ? t('webhooks.inbound.rulesLastSeen', { date: formatStamp(row.last_seen_at, i18n.language, true) })
                : t('webhooks.inbound.rulesNeverSeen')}</p>
            </div>
            <Switch aria-label={label} checked={row.enabled} aria-disabled={saving || undefined} onCheckedChange={enabled => void save({ keys: rules.keys, values: row.values, enabled })}/>
          </div>
        </div>;
      })}
      {rules.keys.length > 0 && (values === null
        ? <Button variant="outline" onClick={() => setValues(rules.keys.map(() => ''))}>{t('webhooks.inbound.rulesAdd')}</Button>
        : <form className="webhooks-rule-fields" onSubmit={event => {
          event.preventDefault();
          void save({ keys: rules.keys, values: values.map(manualValue), enabled: rules.new_rows_enabled, create_only: true }).then(ok => { if (ok) setValues(null); });
        }}>
          <p className="owned-agents-meta webhooks-rule-value-hint">{t('webhooks.inbound.rulesValueHint')}</p>
          {rules.keys.map((key, index) => <label key={key}>{key}
            <Input value={values[index] ?? ''} onChange={event => setValues(current => current?.map((value, i) => i === index ? event.target.value : value) ?? null)}/>
          </label>)}
          <Button type="submit" disabled={saving}>{t('webhooks.inbound.rulesAdd')}</Button>
          <Button type="button" variant="outline" onClick={() => setValues(null)}>{t('webhooks.common.cancel')}</Button>
        </form>)}
      {saveError && <SettingsAlert>{saveError === 'limit'
        ? t('webhooks.inbound.rulesLimit')
        : t('webhooks.inbound.rulesSaveError')}</SettingsAlert>}
    </>}
  </section>;
}
