import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { rowsOf, strings, text, unique, type CatalogDocument } from '../../../../../packages/wire-schema/src/model_catalog_document';
import { SettingsListRow, SettingsNotice, SettingsReadOnlyField } from '../SettingsFormParts';
import { CatalogFields, useCatalogStyles } from './catalogParts';

/** 그룹으로 묶은 프리셋 행. 누르면 그 행 아래에 나머지 값을 펼친다. */
export function ModelCatalogPresets({ document }: { document: CatalogDocument }) {
  const { t: translate } = useTranslation();
  const styles = useCatalogStyles();
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const presets = rowsOf(document, 'presets').map((preset, index) => ({ preset, index, group: text(preset.group) }));
  if (!presets.length) return <SettingsNotice text={translate('admin:modelCatalog.noPresets')} />;
  const sections = ['', ...unique([...strings(document.groups), ...strings(presets.map(item => item.group))])]
    .map(name => ({ name, rows: presets.filter(item => item.group === name) }))
    .filter(section => section.rows.length);
  const toggle = (index: number) => setOpen(current => {
    const next = new Set(current);
    if (!next.delete(index)) next.add(index);
    return next;
  });
  return <View>
    {sections.map((section, sectionAt) => <View key={section.name}>
      {section.name ? <Text style={[styles.groupName, sectionAt === 0 && styles.flushTop]}>{section.name}</Text> : null}
      {section.rows.map(({ preset, index }, rowAt) => {
        const expanded = open.has(index);
        const last = sectionAt === sections.length - 1 && rowAt === section.rows.length - 1;
        const label = text(preset.label);
        const values = [label ? preset.id : '', preset.backend, preset.model].map(text).filter(Boolean);
        const topEdge = rowAt === 0 && (section.name ? styles.groupFirstRow : styles.flushTop);
        return <View key={index}>
          <SettingsListRow testID={`model-catalog-preset-${index}`} title={label || text(preset.id)}
            detail={values.length ? values : undefined}
            expanded={expanded} divider={!expanded && !last} onPress={() => toggle(index)}
            style={[topEdge, last && !expanded && styles.flushBottom]} />
          {expanded ? <PresetDetail preset={preset} last={last} testID={`model-catalog-preset-detail-${index}`} /> : null}
        </View>;
      })}
    </View>)}
  </View>;
}

function PresetDetail({ preset, last, testID }: { preset: Record<string, unknown>; last: boolean; testID: string }) {
  const { t: translate } = useTranslation();
  const styles = useCatalogStyles();
  const unset = translate('admin:modelCatalog.unset');
  const provider = text(preset.provider);
  return <View testID={testID} style={[styles.detail, last && styles.lastRow]}>
    <CatalogFields>
      <SettingsReadOnlyField label={translate('admin:modelCatalog.provider')} value={provider || unset} identifier={Boolean(provider)} />
      <SettingsReadOnlyField label={translate('admin:modelCatalog.group')} value={text(preset.group) || unset} />
      <SettingsReadOnlyField label={translate('admin:modelCatalog.efforts')} value={strings(preset.supported_efforts).join(', ') || unset} />
      <SettingsReadOnlyField label={translate('admin:modelCatalog.defaultEffort')} value={text(preset.default_effort) || unset} />
      <SettingsReadOnlyField label={translate('admin:modelCatalog.contextWindow')} value={text(preset.context_window) || unset} />
      <SettingsReadOnlyField label={translate('admin:modelCatalog.trusted')} value={translate(preset.trusted_execution === true ? 'app-settings:modelCatalog.on' : 'app-settings:modelCatalog.off')} />
    </CatalogFields>
  </View>;
}
