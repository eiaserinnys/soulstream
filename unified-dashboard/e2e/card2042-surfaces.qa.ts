import { expect, test } from './test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { installV3VisualQaRoutes } from './v3-visual-fixtures';

const output=process.env.PROBE_OUT!;
for(const [name,url] of [['samples','/components'],['attachments','/dialogues?sample=card-attachments'],['pas-expansion','/components?sample=pas-card']] as const){
 test(`공용 항목 ${name}`,async({page})=>{
  await page.setViewportSize({width:1440,height:1000});
  await page.addInitScript(()=>{
   localStorage.setItem('ls.webglGlass','0');
   Object.defineProperty(navigator.serviceWorker,'register',{configurable:true,value:async()=>({update:async()=>undefined,active:null,addEventListener:()=>undefined})});
   Object.defineProperty(navigator.serviceWorker,'controller',{configurable:true,get:()=>null});
  });
  await installV3VisualQaRoutes(page);
  await page.route('**/api/auth/config',route=>route.fulfill({json:{authEnabled:true,devModeEnabled:false}}));
  await page.route('**/api/auth/status',route=>route.fulfill({json:{authenticated:true,user:{email:'qa@example.test',name:'QA',isAdmin:true}}}));
  await page.goto(url);
  if(name==='pas-expansion'){
   await page.getByRole('button',{name:'앞 장'}).click();
   await page.getByRole('heading',{level:2}).getByRole('button').click();
  }
  const scope=name==='samples'?page.getByTestId('card-check-items-samples'):page.locator('body');
  const rows=scope.locator('.v3-card-check-item-row');
  await expect(rows.first()).toBeVisible({timeout:30000});
  await rows.first().scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(output,`surface-web-${name}.png`),animations:'disabled'});
  const info=await rows.evaluateAll(elements=>elements.map(row=>({title:row.querySelector('.v3-card-check-item-title')?.textContent,wordBreak:getComputedStyle(row.querySelector('.v3-card-check-item-title')!).wordBreak})));
  writeFileSync(path.join(output,`surface-web-${name}.json`),JSON.stringify(info,null,2));
  for(const row of info)expect(row.wordBreak).toBe('keep-all');
 });
}
