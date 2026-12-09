import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { asRecord } from '../../../../../packages/wire-schema/src/json_record';
import {
  modelsWithoutPreset, TASK_KEYS, text, type CatalogDocument, type DiscoveredModel, type ModelCatalogPayload,
} from '../../../../../packages/wire-schema/src/model_catalog_document';
import { translate as appTranslate } from '../../../i18n/appI18n';
import { readAdminFailure } from '../adminSettingsFailure';
import { SettingsLoadState } from '../SettingsAdminStates';
import { SettingsFormGroup, SettingsNotice, SettingsReadOnlyField, SettingsValueLine, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsSection } from '../SettingsSection';
import { useAdminSetting } from '../useAdminSetting';
import { CatalogFields, CatalogLoadState, useCatalogStyles } from './catalogParts';
import { ModelCatalogPresets } from './ModelCatalogPresets';
import { ModelCatalogPrices } from './ModelCatalogPrices';

interface Props { flattened: boolean; serverUrl: string; active: boolean }

const TASK_LABELS: Record<(typeof TASK_KEYS)[number], string> = {
  turn_summary: 'admin:modelCatalog.turnSummary',
  turn_story: 'admin:modelCatalog.turnStory',
  instruction_extraction: 'admin:modelCatalog.instructionExtraction',
};

export function ModelCatalogSettingsSection(props: Props) {
  return <ModelCatalog key={props.serverUrl} {...props} />;
}

function ModelCatalog({ flattened, serverUrl, active }: Props) {
  const { t: translate } = useTranslation();
  const styles = useCatalogStyles();
  const catalog = useAdminSetting<ModelCatalogPayload, ModelCatalogPayload>({
    serverUrl, active,
    read: api => api.getModelCatalog(),
    toDraft: payload => payload,
    describeLoadError: cause => {
      const failure = readAdminFailure(cause);
      return failure.status && failure.serverMessage ? failure.message : appTranslate('admin:modelCatalog.loadError');
    },
  });
  const discovered = useAdminSetting<DiscoveredModel[], DiscoveredModel[]>({
    serverUrl, active,
    read: async api => (await api.listDiscoveredModels()).models,
    toDraft: models => models,
    describeLoadError: () => appTranslate('admin:modelCatalog.discoveredError'),
  });
  const document = catalog.payload?.value ?? null;
  const framed = !catalog.loadError && (!catalog.payload || document !== null);

  const frame = (id: string, titleKey: string, content: React.ReactNode) =>
    <SettingsFormGroup key={id} title={translate(titleKey)}><View testID={`model-catalog-${id}`}>{content}</View></SettingsFormGroup>;
  const fromDocument = (id: string, titleKey: string, content: (value: CatalogDocument) => React.ReactNode) =>
    frame(id, titleKey, document ? content(document) : <CatalogLoadState setting={catalog} testID={`model-catalog-${id}`} />);

  return <View testID="settings-section-model-catalog">
    <View style={styles.head}><SettingsNotice text={translate('app-settings:modelCatalog.viewOnly')} /></View>
    <SettingsSection id="model-catalog-groups" title={translate('settings:tabs.model_catalog.label')} flattened={flattened} fullWidthChildIndexes={[0, 1, 2, 3]}>
      {framed ? [
        fromDocument('presets', 'admin:modelCatalog.presets', value => <ModelCatalogPresets document={value} />),
        frame('discovered', 'admin:modelCatalog.discovered', document && discovered.payload && !discovered.loadError
          ? <DiscoveredRows models={modelsWithoutPreset(discovered.payload, document)} />
          : <CatalogLoadState setting={discovered.loadError || document ? discovered : catalog} testID="model-catalog-discovered" />),
        fromDocument('prices', 'admin:modelCatalog.prices', value => <ModelCatalogPrices document={value} />),
        fromDocument('defaults', 'admin:modelCatalog.defaults', value => <DefaultPresets document={value} />),
      ] : <SettingsFormGroup key="state">
        {catalog.loadError ? <SettingsLoadState setting={catalog} testID="model-catalog" /> : <SettingsNotice text={translate('admin:modelCatalog.empty')} />}
      </SettingsFormGroup>}
    </SettingsSection>
  </View>;
}

function DiscoveredRows({ models }: { models: DiscoveredModel[] }) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const styles = useCatalogStyles();
  if (!models.length) return <SettingsNotice text={translate('admin:modelCatalog.discoveredEmpty')} />;
  return <View>
    {models.map((model, index) => <View key={model.id} testID={`model-catalog-found-${index}`} style={[styles.readRow, index === 0 && styles.flushTop, index === models.length - 1 && styles.lastRow]}>
      <Text selectable style={form.body}>{model.label || model.id}</Text>
      <SettingsValueLine identifier selectable values={[model.backend, model.model, model.nodes].filter(value => value.length)} />
    </View>)}
  </View>;
}

function DefaultPresets({ document }: { document: CatalogDocument }) {
  const { t: translate } = useTranslation();
  const field = (labelKey: string, defaults: unknown) => {
    const preset = text(asRecord(defaults)?.model_preset);
    return <SettingsReadOnlyField key={labelKey} label={translate(labelKey)} value={preset || translate('admin:modelCatalog.unset')} identifier={Boolean(preset)} />;
  };
  const tasks = asRecord(document.task_defaults) ?? {};
  return <CatalogFields>
    {field('admin:modelCatalog.persistentPreset', document.persistent_defaults)}
    {TASK_KEYS.map(key => field(TASK_LABELS[key], tasks[key]))}
  </CatalogFields>;
}
