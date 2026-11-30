export function useIdTokenAuthRequest() {
  return [{}, null, async () => ({ type: 'dismiss' })] as const;
}
