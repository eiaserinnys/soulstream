import * as ImagePicker from 'expo-image-picker';
import { Alert } from 'react-native';
import { translate } from '../../../i18n/appI18n';

const MAX_PORTRAIT_BYTES = 5 * 1024 * 1024;

export interface PortraitFile { uri: string; base64: string; mime: string }

function portraitMime(base64: string): string | null {
  if (base64.startsWith('iVBORw0KGgo')) return 'image/png';
  if (base64.startsWith('/9j/')) return 'image/jpeg';
  if (base64.startsWith('R0lGOD')) return 'image/gif';
  if (base64.startsWith('UklGR') && base64.slice(11, 16) === 'XRUJQ') return 'image/webp';
  return null;
}

export async function pickPortrait(): Promise<{ file: PortraitFile } | { problem: string } | null> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) {
    Alert.alert(translate('app-settings:settingsContent.permissionRequired'), translate('app-settings:settingsContent.allowAccessToYourPhotoLibrary'));
    return null;
  }
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, quality: 0.9, base64: true });
  if (result.canceled) return null;
  const { uri, base64 } = result.assets[0];
  const mime = base64 ? portraitMime(base64) : null;
  if (!base64 || !mime) return { problem: translate('agents:portrait.invalidFormat') };
  const bytes = base64.length / 4 * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
  if (bytes > MAX_PORTRAIT_BYTES) return { problem: translate('app-settings:agentSettings.portraitTooLarge') };
  return { file: { uri, base64, mime } };
}
