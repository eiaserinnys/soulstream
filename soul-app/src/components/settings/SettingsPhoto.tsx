import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';
import { View, TouchableWithoutFeedback, StyleSheet, type ImageSourcePropType } from 'react-native';
import { ImageViewerModal } from '../ImageViewerModal';
import { RemoteImage, type RemoteImageProps } from '../RemoteImage';
const fallback = require('../../../assets/settings-wallpaper-fallback.jpg');
export function SettingsPhoto({ source, style, testID, expandable = false, onFailureChange, ...props }: Omit<RemoteImageProps, 'source' | 'fallback'> & { source: ImageSourcePropType | null; expandable?: boolean; onFailureChange?(failed: boolean): void }) {
  const { t: translate } = useTranslation();
  const [open, setOpen] = useState(false);
  const [failedIdentity, setFailedIdentity] = useState<string | null>(null);
  const identity = JSON.stringify(source);
  useEffect(() => setFailedIdentity(null), [identity]);
  const failed = Boolean(source) && failedIdentity === identity;
  useEffect(() => { onFailureChange?.(failed); }, [failed, identity, onFailureChange]);
  const resolved = !source || failed ? fallback : source;
  const image = <View testID={testID ? `${testID}-frame` : undefined} style={[style, { overflow: 'hidden' }]}>
    <RemoteImage {...props} testID={testID} style={[StyleSheet.absoluteFill, { width: '100%', height: '100%' }]} source={resolved} contentFit="cover" accessibilityLabel={failed ? translate('app-settings:settingsPhoto.couldntLoadYourPhotoShowingASample') : props.accessibilityLabel} onError={() => { if (source && !failed) setFailedIdentity(identity); }}/>
  </View>;
  return <>{expandable ? <TouchableWithoutFeedback accessibilityRole="button" accessibilityLabel={translate('app-settings:settingsPhoto.enlargeBackgroundPhoto')} accessibilityHint={failed ? translate('app-settings:settingsPhoto.couldntLoadYourPhotoShowingASample') : undefined} onPress={() => setOpen(true)}>{image}</TouchableWithoutFeedback> : image}{open ? <ImageViewerModal sources={[resolved]} initialIndex={0} onClose={() => setOpen(false)}/> : null}</>;

}
