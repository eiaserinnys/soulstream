import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { useSettingsStore } from '../../../store/settingsStore';
import { useSessionStore } from '../../../store/sessionStore';
import { CardAssignmentSheet } from '../CardAssignmentSheet';
jest.mock('../../settings/useDashboardAdminStatus', () => ({ usePlannerAccess: () => true }));
test('card target in a child of a closed parent', async () => {
  useSettingsStore.setState({ nodeId: 'node-1' });
  useSessionStore.setState({
    catalog: {
      folders: [
        { id: 'parent', name: 'Parent', projectPageId: 'p-parent', sortOrder: 0 },
        { id: 'child', name: 'Child', parentFolderId: 'parent', projectPageId: 'p-child', sortOrder: 1 },
      ],
      sessions: {},
      folderLevels: { parent: 'edit', child: 'edit' },
      folderRootLevel: 'none',
    } as any,
  });
  const getPage = jest.fn().mockRejectedValue(new Error('page not found: p-parent'));
  const api = {
    getPage,
    listNodes: jest.fn().mockResolvedValue({ nodes: [{ nodeId: 'node-1' }] }),
    listNodeAgents: jest.fn().mockResolvedValue({ agents: [{ id: 'agent-q', name: 'Q' }] }),
    listModelPresets: jest.fn().mockResolvedValue({ model_presets: [] }),
    getPlannerFolder: jest.fn(async (id: string) => ({
      folder: { id, parentFolderId: id === 'child' ? 'parent' : null },
      canOpenPage: false,
      canEditPage: false,
      blocks: [],
    })),
  };
  const onSave = jest.fn().mockResolvedValue(undefined);
  const s = render(
    <CardAssignmentSheet
      folderOnly
      api={api as any}
      value={{ folderId: 'child', nodeId: null, agentId: null, modelPreset: null }}
      onClose={jest.fn()}
      onSave={onSave}
    />,
  );
  await waitFor(() =>
    expect(api.getPlannerFolder).toHaveBeenCalledWith('parent', { includeCompleted: false }),
  );
  expect(s.queryByText(/page not found/)).toBeNull();
  expect(getPage).not.toHaveBeenCalled();
  fireEvent.press(s.getByText('확인'));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ folderId: 'child' })));
});
