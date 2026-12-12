import { useMemo } from 'react';
import {FolderWorkspace} from '../components/planner/FolderWorkspace';
import {createReviewApi,folders,type FolderSessionPageScenario} from './fixtures';
import {withFolderContext} from './folder-context-fixtures';
export function ReviewFolderWorkspace(){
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
    const never=()=>new Promise<never>(()=>{});
    return loading?{...reviewApi,getPage:never,getPlannerFolder:never,getFolderSnapshot:never}:reviewApi;
  },[loading]);
  return <FolderWorkspace api={api} folderId={loading?'public-loading':folders[0].id} folderPageId={loading?'public-loading-page':'public-page'}/>;
}
