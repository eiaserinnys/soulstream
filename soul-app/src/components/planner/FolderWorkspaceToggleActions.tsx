import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useTokens } from '../../theme';
import { PanelHeaderButton, PanelHeaderGroup } from '../split/TabletPaneHeader';

export function FolderWorkspaceToggleActions({ starred, starredDisabled = false, showToggles = true, onToggleStarred, onOpenMenu, onError }: {
  starred: boolean;
  starredDisabled?: boolean;
  showToggles?: boolean;
  onToggleStarred(): Promise<unknown>;
  onOpenMenu?: () => void;
  onError(action: 'starred', error: unknown): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const run = async () => {
    if (starredDisabled || pending || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    try { await onToggleStarred(); }
    catch (error) { onError('starred', error); }
    finally { inFlight.current = false; setPending(false); }
  };
  return <PanelHeaderGroup testID="task-workspace-toggle-actions">
    {showToggles ? <PanelHeaderButton testID="task-workspace-starred-toggle" surfaceTestID="task-workspace-starred-visual" iconTestID="task-workspace-starred-icon"
      icon={starred ? 'star' : 'star-outline'} color={starred ? t.colors.accent : t.colors.textPrimary}
      accessibilityLabel={translate(starred ? 'app-planner:folder.unmarkImportant' : 'app-planner:folder.markImportant')}
      accessibilityState={{ selected: starred, busy: pending }} aria-pressed={starred}
      disabled={starredDisabled || pending} busy={pending} onPress={() => { void run(); }} /> : null}
    {onOpenMenu ? <PanelHeaderButton testID="folder-workspace-menu" surfaceTestID="folder-workspace-menu-visual" icon="ellipsis-horizontal"
      accessibilityLabel={translate('folders:workspace.menu')} onPress={onOpenMenu} /> : null}
  </PanelHeaderGroup>;
}
