import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { asRecord } from '../../../../../packages/wire-schema/src/json_record';
import { RATE_KEYS, rowsOf, text, type CatalogDocument } from '../../../../../packages/wire-schema/src/model_catalog_document';
import { SettingsNotice, SettingsValueLine, useSettingsFormStyles } from '../SettingsFormParts';
import { useSettingsWorkspace } from '../SettingsWorkspaceContext';
import { useCatalogStyles } from './catalogParts';

const RATE_LABELS: Record<(typeof RATE_KEYS)[number], string> = {
  input: 'admin:modelCatalog.rateInput',
  cache_read: 'admin:modelCatalog.rateCacheRead',
  cache_write_5m: 'admin:modelCatalog.rateCacheWrite5m',
  cache_write_1h: 'admin:modelCatalog.rateCacheWrite1h',
  output: 'admin:modelCatalog.rateOutput',
};

export function ModelCatalogPrices({ document }: { document: CatalogDocument }) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const styles = useCatalogStyles();
  const columns = useSettingsWorkspace()?.columns ?? false;
  const snapshot = asRecord(document.price_snapshot) ?? {};
  const basis = [snapshot.currency, snapshot.unit, snapshot.as_of].map(text).filter(Boolean);
  const models = rowsOf(document, 'models');
  const unpriced = translate('admin:modelCatalog.unpriced');
  return <View>
    {basis.length ? <SettingsValueLine testID="model-catalog-price-basis" selectable values={[translate('admin:modelCatalog.priceBasis'), ...basis]} /> : null}
    {models.length ? models.map((row, index) => {
      const name = text(row.display_name);
      const model = text(row.model);
      const rates = asRecord(row.rates);
      return <View key={index} testID={`model-catalog-price-${index}`} style={[styles.readRow, index === models.length - 1 && styles.lastRow]}>
        {name ? <Text selectable style={form.body}>{name}</Text> : null}
        {model ? <Text selectable style={[form.help, form.identifier]}>{model}</Text> : null}
        {rates ? <View style={columns ? styles.rateGrid : undefined}>
          {RATE_KEYS.map(key => <View key={key} style={columns ? styles.rateCell : styles.rateLine}>
            <Text style={[form.help, styles.rateLabel]}>{translate(RATE_LABELS[key])}</Text>
            <Text selectable style={form.body}>{text(rates[key]) || unpriced}</Text>
          </View>)}
        </View> : <Text style={form.body}>{unpriced}</Text>}
      </View>;
    }) : <SettingsNotice text={translate('admin:modelCatalog.noModels')} />}
  </View>;
}
