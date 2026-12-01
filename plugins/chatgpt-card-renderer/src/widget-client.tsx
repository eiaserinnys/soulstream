import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {createInstance,type i18n} from 'i18next';
import {I18nextProvider} from 'react-i18next';
import {intlLocale,resolveLanguage,widgetDictionaries,type Language} from '../../../packages/i18n/src/widget';
import {ReadOnlyCardList} from '../../../unified-dashboard/client/v3/ReadOnlyCardList';
import {createWidgetBridge,type SyncStatus,type WidgetState} from './widget-bridge';
declare global {interface Window {openai?:{locale?:unknown}}}
const resources=Object.fromEntries(Object.entries(widgetDictionaries).map(([code,translation])=>[code,{translation}]));
const instances=new Map<Language,i18n>();
function widgetI18n(language:Language){
 let instance=instances.get(language);
 if(!instance){
  instance=createInstance();
  void instance.init({lng:language,fallbackLng:{en:['ko'],default:['en']},resources,interpolation:{escapeValue:false},initAsync:false});
  instances.set(language,instance);
 }
 return instance;
}
/** The host's locale (MCP Apps hostContext, then window.openai), else the browser's. */
function widgetLanguage(hostLocale:string|null){
 const openaiLocale=typeof window.openai?.locale==='string'?window.openai.locale:null;
 const locale=hostLocale||openaiLocale;
 return resolveLanguage(undefined,locale?[locale]:navigator.languages);
}
function syncText(i18n:i18n,language:Language,status:SyncStatus){
 if(status.kind==='recent')return i18n.t('cards.widget.syncedRecently',{time:new Date(status.fetchedAt).toLocaleTimeString(intlLocale(language))});
 return i18n.t(status.kind==='failed'?'cards.widget.syncFailed':'cards.widget.snapshot');
}
function failureSummary(i18n:i18n,{previous}:{previous:number|null}){
 return previous===null?i18n.t('cards.widget.failedSummary'):i18n.t('cards.widget.failedSummaryPrevious',{count:previous});
}
const root=createRoot(document.getElementById('root')!);
let refresh=()=>{};
function render(state:WidgetState){
 const language=widgetLanguage(state.hostLocale);
 const i18n=widgetI18n(language);
 document.documentElement.lang=language;
 flushSync(()=>root.render(<I18nextProvider i18n={i18n}><main className="v3-shell widget-shell">
  <div className="v3-detail-scroll"><ReadOnlyCardList cards={state.cards} total={state.total} hasData={state.hasData}
   disabled={state.disposed} refresh={state.sync?{pending:state.pending,onRefresh:()=>refresh()}:undefined}
   notice={state.notice?i18n.t(`cards.widget.${state.notice}`):''} summaryOverride={state.failure?failureSummary(i18n,state.failure):undefined}/>
   <footer id="sync-status" className="widget-meta">{syncText(i18n,language,state.syncStatus)}</footer>
  </div>
 </main></I18nextProvider>));
}
refresh=createWidgetBridge(render).refresh;
