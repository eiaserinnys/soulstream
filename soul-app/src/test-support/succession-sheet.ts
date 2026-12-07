import type { PlannerFolder } from '../api/plannerTypes';

export function affectedFolder(): PlannerFolder {
  return {
    page: {
      id: '1822c134-b7a7-403e-8d20-a9d87a0bbff7',
      title: '소울앱 오동작 수정',
      version: 1,
      archived: false,
      metadata: {},
      createdAt: '', updatedAt: '',
    },
    blocks: [{
      id: 'description',
      pageId: '1822c134-b7a7-403e-8d20-a9d87a0bbff7',
      parentId: null,
      positionKey: 'V',
      blockType: 'paragraph',
      text: 'iPad에서 새 세션 시작 시 앱이 종료된다.',
      properties: {},
      collapsed: false,
    }],
    folderId: '1822c134-b7a7-403e-8d20-a9d87a0bbff7',
    folderSummary: {
      id: '1822c134-b7a7-403e-8d20-a9d87a0bbff7',
      title: '소울앱 오동작 수정',
      status: 'open',
      archived: false,
      version: 1,
      itemCounts: {},
      itemTotal: 0,
      completedItemCount: 0,
      assignee: 'agent-s-opus',
    },
    status: 'open',
    assignee: 'agent-s-opus',
    contextCount: 0,
    progress: null,
    projectPageId: null,
    sessions: [],
    sessionIds: [],
  };
}

export function idleChatAttachments() {
  return {
    attachments: [],
    uploading: false,
    attachmentsReady: true,
    pickAttachment: jest.fn(),
    uploadAttachment: jest.fn(),
    removeAttachment: jest.fn(),
    clearAttachments: jest.fn(),
  };
}
