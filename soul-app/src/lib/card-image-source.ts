import type { ImageURISource } from 'react-native';

const sources = new Map<string, ImageURISource>();

export function cardImageSource(url: string, serverUrl: string, jwt: string | null): ImageURISource {
  const uri = serverUrl ? new URL(url, serverUrl).href : url;
  const sameOrigin = serverUrl && new URL(uri).origin === new URL(serverUrl).origin;
  const authorization = jwt && sameOrigin ? `Bearer ${jwt}` : undefined;
  const key = JSON.stringify([uri, authorization]);
  const previous = sources.get(key);
  if (previous) return previous;
  const source = { uri, ...(authorization ? { headers: { Authorization: authorization } } : {}) };
  sources.set(key, source);
  return source;
}
