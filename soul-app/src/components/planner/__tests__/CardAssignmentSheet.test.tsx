jest.mock('../../settings/useDashboardAdminStatus', () => ({ ...jest.requireActual('../../settings/useDashboardAdminStatus'), usePlannerAccess: () => true }));
import { Text } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { useSettingsStore } from '../../../store/settingsStore';
import { useSessionStore } from '../../../store/sessionStore';
import { CardAssignmentSheet } from '../CardAssignmentSheet';

test.each([null, 'sol'])('노드 미지정 폴더의 기본 담당과 소진 모델 %s를 현재 노드에 유지하고 확인한다', async modelPreset => {
  useSettingsStore.setState({ nodeId: 'node-1' });
  useSessionStore.setState({ catalog: { folders: [{ id: 'folder-1', name: '폴더', archived: false }], sessions: {} } as any });
  const api = { listNodes: jest.fn().mockResolvedValue({ nodes: [{ nodeId: 'node-1' }] }),
    listNodeAgents: jest.fn().mockResolvedValue({ agents: [{ id: 'agent-q', name: '라온빈' }] }),
    listModelPresets: jest.fn().mockResolvedValue({ model_presets: [{ id: 'sol', label: 'Quebec', available: true, reason: 'quota_exhausted' }] }),
    getPlannerFolder: jest.fn().mockResolvedValue({ folder: { parentFolderId: null }, blocks: [
      { id: 'defaults', blockType: 'session_defaults', properties: { agentId: 'agent-q', modelPreset } },
    ] }),
  };
  const onSave = jest.fn().mockResolvedValue(undefined);
  const screen = render(<CardAssignmentSheet api={api as any} value={{ folderId: 'folder-1', nodeId: null, agentId: null, modelPreset: null }} onClose={jest.fn()} onSave={onSave} />);
  await waitFor(() => expect(screen.getByText('라온빈')).toBeTruthy());
  fireEvent.press(screen.getByText('확인'));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ folderId: 'folder-1', nodeId: 'node-1', agentId: 'agent-q', modelPreset }));
});


test('폴더 칩의 선택 시트는 폴더만 보이고 기본 담당을 적용한다', async () => {
  useSettingsStore.setState({ nodeId: 'node-1' });
  useSessionStore.setState({ catalog: { folders: [{ id: 'folder-1', name: '폴더', archived: false }], sessions: {} } as any });
  const api = { listNodes: jest.fn().mockResolvedValue({ nodes: [{ nodeId: 'node-1' }] }),
    listNodeAgents: jest.fn().mockResolvedValue({ agents: [{ id: 'agent-q', name: '라온빈' }] }),
    listModelPresets: jest.fn().mockResolvedValue({ model_presets: [] }),
    getPlannerFolder: jest.fn().mockResolvedValue({ folder: { parentFolderId: null }, blocks: [
      { id: 'defaults', blockType: 'session_defaults', properties: { agentId: 'agent-q' } },
    ] }),
  };
  const onSave = jest.fn().mockResolvedValue(undefined);
  const screen = render(<CardAssignmentSheet folderOnly api={api as any} value={{ folderId: 'folder-1', nodeId: null, agentId: null, modelPreset: null }} onClose={jest.fn()} onSave={onSave} />);
  await waitFor(() => expect(screen.getByRole('button', { name: '확인' }).props.accessibilityState.disabled).toBe(false));
  expect(screen.queryByText('노드')).toBeNull();
  expect(screen.queryByText('에이전트')).toBeNull();
  await waitFor(() => expect(api.getPlannerFolder).toHaveBeenCalled());
  fireEvent.press(screen.getByText('확인'));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ folderId: 'folder-1', nodeId: 'node-1', agentId: 'agent-q', modelPreset: null }));
});

test.each(['node-1', null])('상세 폴더 이동은 공통 선택기를 쓰고 지정 노드 %s를 보존한다', async (nodeId) => {
  useSettingsStore.setState({ nodeId: 'node-1' });
  useSessionStore.setState({ catalog: { folders: [{ id: 'folder-1', name: '첫 폴더' }, { id: 'folder-2', name: '둘째 폴더' }], sessions: {} } as any });
  const api = { listNodes: jest.fn().mockResolvedValue({ nodes: [{ nodeId: 'node-1' }] }), listNodeAgents: jest.fn().mockResolvedValue({ agents: [{ id: 'agent-q', name: '라온빈' }] }), listModelPresets: jest.fn().mockResolvedValue({ model_presets: [] }), getStarredFolders: jest.fn().mockResolvedValue({ items: [], nextCursor: null }) };
  const onSave = jest.fn().mockResolvedValue(undefined);
  const screen = render(<CardAssignmentSheet api={api as any} mode="edit" value={{ folderId: 'folder-1', nodeId, agentId: 'agent-q', modelPreset: null }} onClose={jest.fn()} onSave={onSave} />);
  await waitFor(() => expect(screen.getByText('라온빈')).toBeTruthy());
  await act(async () => fireEvent.press(screen.getByText('폴더')));
  expect(screen.getByText('별표')).toBeTruthy();
  fireEvent.press(screen.getByText('전체'));
  fireEvent.changeText(screen.getByLabelText('폴더 검색'), '둘째');
  fireEvent.press(screen.getByText('둘째 폴더'));
  fireEvent.press(screen.getByText('확인'));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ folderId: 'folder-2', nodeId, agentId: 'agent-q', modelPreset: null }));
});

test('실행 보완은 기본 노드와 기본 모델을 명시적으로 저장한다',async()=>{
 useSettingsStore.setState({nodeId:'node-1'});
 useSessionStore.setState({catalog:{folders:[{id:'folder-1',name:'폴더'}],sessions:{}} as any});
 const api={listNodes:jest.fn().mockResolvedValue({nodes:[{nodeId:'node-1'}]}),
  listNodeAgents:jest.fn().mockResolvedValue({agents:[{id:'agent-q',name:'라온빈',default_preset:'sol'}]}),
  listModelPresets:jest.fn().mockResolvedValue({model_presets:[{id:'sol',label:'Quebec',available:true,reason:'quota_exhausted'}]})};
 const save=jest.fn().mockResolvedValue(undefined);
 const screen=render(<CardAssignmentSheet api={api as any} mode="edit" startAfterSave value={{folderId:'folder-1',nodeId:null,agentId:'agent-q',modelPreset:null}} onClose={jest.fn()} onSave={save}/>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'확인'}).props.accessibilityState.disabled).toBe(false));
 await act(async()=>fireEvent.press(screen.getByText('확인')));
 expect(save).toHaveBeenCalledWith({folderId:'folder-1',nodeId:'node-1',agentId:'agent-q',modelPreset:'sol'});
});

test('모델 값만 두 줄까지 보이고 다른 행은 한 줄이다', async () => {
  useSettingsStore.setState({ nodeId: 'node-1' });
  useSessionStore.setState({ catalog: { folders: [{ id: 'folder-1', name: '폴더', archived: false }], sessions: {} } as any });
  const api = { listNodes: jest.fn().mockResolvedValue({ nodes: [{ nodeId: 'node-1' }] }),
    listNodeAgents: jest.fn().mockResolvedValue({ agents: [{ id: 'agent-q', name: '라온빈' }] }),
    listModelPresets: jest.fn().mockResolvedValue({ model_presets: [] }),
    getPlannerFolder: jest.fn().mockResolvedValue({ folder: { parentFolderId: null }, blocks: [] }),
  };
  const screen = render(<CardAssignmentSheet api={api as any} value={{ folderId: 'folder-1', nodeId: 'node-1', agentId: 'agent-q', modelPreset: null }} onClose={jest.fn()} onSave={jest.fn()} />);
  await waitFor(() => expect(screen.getByText('라온빈')).toBeTruthy());
  const lines = screen.UNSAFE_getAllByType(Text).map(text => text.props.numberOfLines).filter(value => value !== undefined);
  expect(lines).toEqual([1, 1, 1, 2]);
});
