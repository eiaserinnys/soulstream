import { useEffect } from 'react';
import { View } from 'react-native';
import { AppNoticeBanner } from '../components/AppNoticeBanner';
import { installProductionGlobalErrorHandler, type GlobalErrorHandler } from '../lib/global-error-handler';
import { useTokens } from '../theme';

export function ReviewGlobalError() {
  const t = useTokens();
  useEffect(() => {
    let handler: GlobalErrorHandler = () => {};
    installProductionGlobalErrorHandler({
      errorUtils: { getGlobalHandler: () => () => {}, setGlobalHandler: (next) => { handler = next; } },
      isDev: false,
      log: () => {},
    });
    handler(new Error('component review'), true);
  }, []);
  return <View testID="global-error-review" style={{ flex: 1, backgroundColor: t.colors.background }}>
    <AppNoticeBanner autoDismissMs={600_000} />
  </View>;
}
