import { ApiHttpError } from '../api/clientCore';
import { StarredFoldersWorkspace } from '../screens/StarredFoldersScreen';
import { useMemo } from 'react';
import {FolderWorkspace} from '../components/planner/FolderWorkspace';
import {createReviewApi,folders,type FolderSessionPageScenario} from './fixtures';
import {withFolderContext} from './folder-context-fixtures';
export function ReviewFolderWorkspace(){
  const sample = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('plannerSample');
  const loading=typeof window!=='undefined'&&new URLSearchParams(window.location.search).get('state')==='loading';
  const api=useMemo(()=>{
    const requestedScenario=typeof window==='undefined'?null:new URLSearchParams(window.location.search).get('folderSessionPages');
    const folderSessionPages:FolderSessionPageScenario|undefined=requestedScenario==='many'||requestedScenario==='short'?requestedScenario:undefined;
    const reviewApi=withFolderContext(createReviewApi('normal',{manyCompleted:true,folderSessionPages,onFolderSessionPageRequest:(pageId,cursor,releaseResponse)=>{
      if(typeof window==='undefined')return;
      const target=window as Window&{__folderSessionPageRequests?:Array<{pageId:string;cursor:string|null}>;__releaseFolderSessionPageTwo?:Array<()=>void>};
      (target.__folderSessionPageRequests??=[]).push({pageId,cursor});
      if(releaseResponse)(target.__releaseFolderSessionPageTwo??=[]).push(releaseResponse);
    }}));
    if (sample === 'error' || sample === 'denied') {
      const status = sample === 'denied' ? 403 : 500;
      const body = JSON.stringify({ error: { code: status === 403 ? 'FOLDER_ACCESS_DENIED' : 'SERVER_ERROR' } });
      return { ...reviewApi, getStarredFolders: async () => {
        throw new ApiHttpError(`[getStarredFolders] HTTP ${status} — ${body}`, status, body);
      } };
    }
    if (sample === 'empty') return { ...reviewApi, getStarredFolders: async () => ({ items: [], nextCursor: null }) };
    if (sample === 'closed' || sample === 'home') {
      const open = sample === 'home';
      return { ...reviewApi, getPlannerCatalog: async () => ({
        folders: [{ ...folders[0], kind: open ? 'home' as const : 'normal' as const }],
        folderLevels: { [folders[0].id]: open ? 'manage' as const : 'view' as const },
      }), getPlannerFolder: async (id: string) => {
        const detail = await reviewApi.getPlannerFolder(id);
        return { ...detail, folder: { ...detail.folder, kind: open ? 'home' as const : 'normal' as const }, canOpenPage: open, canEditPage: open,
          page: { ...detail.page, title: open ? '내 홈' : '공유 프로젝트' },
          blocks: open ? (await reviewApi.getPage(detail.page.id)).blocks : [] };
      } };
    }
    const never=()=>new Promise<never>(()=>{});
    return loading?{...reviewApi,getPage:never,getPlannerFolder:never,getFolderSnapshot:never}:reviewApi;
  },[loading,sample]);
  if (sample === 'denied' || sample === 'error' || sample === 'empty' || sample === 'full') return <StarredFoldersWorkspace api={api} />;
  return <FolderWorkspace api={api} folderId={loading?'public-loading':folders[0].id} folderPageId={loading?'public-loading-page':'public-page'}/>;
}
