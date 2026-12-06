import { validPublishOrigins } from "../../../packages/soul-ui/src/lib/custom-view-binding";
export function webViewContentLinks(serverUrl: string, openContentLink: (url: string) => unknown, origins: readonly string[] = []) {
  const origin = serverUrl ? new URL(serverUrl).origin : null;
  return {
    originWhitelist: ['about:blank', ...(origin ? [origin] : []), ...validPublishOrigins(origins)],
    onShouldStartLoadWithRequest: ({ url }: { url: string }) => {
      if (!origin || url === 'about:blank') return true;
      try {
        if (new URL(url).origin === origin) {
          void openContentLink(url);
          return false;
        }
      } catch { /* WebView keeps its normal handling for other URLs. */ }
      return true;
    },
  };
}
