import { Asset } from 'expo-asset';

// Native OS picker simulation only. The operational hook and upload API fixture
// run unchanged; this is not evidence of photo-library permission on iOS.
export const ActionSheetIOS = {
  showActionSheetWithOptions: (_options: unknown, callback: (index: number) => void) => callback(0),
};
export const ImagePicker = {
  MediaTypeOptions: { Images: "images" },
  requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
  launchImageLibraryAsync: async (options?: { base64?: boolean }) => ({ canceled: false, assets: [{
    uri: Asset.fromModule(require('../../assets/icon.png')).uri,
    fileName: '공개 예시 사진.png', mimeType: 'image/png',
    ...(options?.base64 ? { base64: new URLSearchParams(window.location.search).get('state') === 'mcp-icon-upload-gif'
      ? 'R0lGODdh' : new URLSearchParams(window.location.search).get('state') === 'mcp-icon-upload-large'
        ? 'iVBORw0KGgo' + 'A'.repeat(350000) : 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aX8AAAAASUVORK5CYII=' } : {}),
  }] }),
};
export const DocumentPicker = {
  getDocumentAsync: async () => ({ canceled: true, assets: [] }),
};
