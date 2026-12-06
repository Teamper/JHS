import { hasVisualBaseline } from "../harness/visual-baselines.js";
import { clickSettingsCategory } from "../harness/settings-navigation.js";
import {test,expect} from "@playwright/test";
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {resolve} from "node:path";
import {fulfillHostFixtures,injectUserscriptRuntime} from "../harness/runtime.js";
import {injectRealLayer} from "../harness/real-layer.js";
import {boot} from "../harness/ui-root-scenes.js";
const before=process.env.JHS_CAPTURE_BEFORE==='1';
async function settleFeedback(page){await page.mouse.move(5,5);await expect(page.locator('.toastify')).toHaveCount(0,{timeout:10000});}
async function answerImportConfirmation(page,accept){
 const confirmation=page.locator('.layui-layer-dialog').filter({hasText:/导入\s+\d+\s+条记录/});
 await expect(confirmation).toHaveCount(1);
 await confirmation.locator(accept?'.layui-layer-btn1':'.layui-layer-btn0').click();
 await expect(confirmation).toHaveCount(0);
}
async function capture(page,info,name){const folder=resolve(process.env.JHS_DETAIL_CAPTURE_ROOT || '../../output/ui-detail-regression',before?'before':'after',info.project.name);await mkdir(folder,{recursive:true});await page.evaluate(()=>document.fonts.ready);await page.screenshot({path:resolve(folder,name+'.png'),animations:'disabled'});if(!before&&hasVisualBaseline(info))await expect.soft(page).toHaveScreenshot('detail-fix-'+name+'.png',{maxDiffPixelRatio:.02});return folder;}
const options=theme=>({hostStyles:true,realFeedback:true,settingOverrides:{themeMode:theme,enableLoadScreenShot:'no',enableLoadPreviewVideo:'no',enableLoadReview:'no',enableLoadOtherSite:'no',enableLoadRelatedList:'no'},beforeUserscriptInjection:injectRealLayer});
async function imageRoutes(context){await context.route('https://images.example.test/**',route=>{const cover=route.request().url().includes('cover'),long=route.request().url().includes('long');const portrait=route.request().url().includes('cover-0');const width=portrait?200:640,height=long?1600:portrait?300:420;return route.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" font-family="Arial, Microsoft YaHei UI, sans-serif" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#63768c"/><text x="12" y="45" fill="white" font-size="26">${cover?'推荐封面':long?'长缩略图':'宿主截图'}</text></svg>`});});}
for(const theme of ['light','dark'])for(const path of ['direct','iframe'])test(`nested native gallery and recommendations ${path} ${theme}`,async({page,context},info)=>{
 const responses=[];page.on('response',response=>{if(response.url().includes('images.example.test'))responses.push({url:response.url(),status:response.status()});});page.on('requestfailed',request=>{if(request.url().includes('example.test'))responses.push({url:request.url(),failure:request.failure()?.errorText});});
 await fulfillHostFixtures(context);await imageRoutes(context);const html=await readFile(new URL('../fixtures/javdb-detail-native-media.html',import.meta.url),'utf8');await context.route('https://javdb.com/v/**',route=>route.fulfill({contentType:'text/html',body:html}));let frame=page;
 if(path==='direct'){await page.goto('https://javdb.com/v/media-fixture');await injectUserscriptRuntime(page,options(theme));}
 else{await page.goto('https://javdb.com/');await injectUserscriptRuntime(page,options(theme));const navigation=page.waitForEvent('framenavigated',{predicate:f=>f.url().includes('/v/media-fixture')});await page.evaluate(()=>window.utils.openPage('https://javdb.com/v/media-fixture','ABC-123'));frame=await navigation;await frame.waitForLoadState('domcontentloaded');await injectUserscriptRuntime(frame,options(theme));}
 const gallery=frame.locator('.tile-images');await gallery.scrollIntoViewIfNeeded();await frame.locator('.tile-item img').evaluateAll(images=>Promise.all(images.map(image=>image.decode())));
 const metrics=await gallery.evaluate(root=>({build:document.documentElement.getAttribute('data-jhs-dev-build'),height:root.getBoundingClientRect().height,width:root.getBoundingClientRect().width,display:getComputedStyle(root).display,images:[...root.querySelectorAll('img')].map(image=>({currentSrc:image.currentSrc,naturalWidth:image.naturalWidth,complete:image.complete,width:image.getBoundingClientRect().width,height:image.getBoundingClientRect().height,visibility:getComputedStyle(image).visibility,objectFit:getComputedStyle(image).objectFit,anchorWidth:image.closest('a').getBoundingClientRect().width}))}));
 const folder=await capture(page,info,`gallery-${path}-${theme}`);await writeFile(resolve(folder,`gallery-${path}-${theme}.json`),JSON.stringify({...metrics,requests:responses},null,2));
 if(!before){expect(metrics.height).toBeLessThan(600);expect(metrics.images.every(i=>i.complete&&i.naturalWidth>0&&i.width>=112&&i.width<=145&&i.height>50&&i.visibility==='visible')).toBe(true);await expect(gallery).toHaveCSS('gap','8px');await expect(gallery).toHaveCSS('padding','12px');
 await frame.evaluate(()=>{window.__nativeClicks=0;document.querySelector('.tile-item').addEventListener('click',e=>{e.preventDefault();window.__nativeClicks++;});});await frame.locator('.tile-item').first().click();expect(await frame.evaluate(()=>window.__nativeClicks)).toBe(0);await expect(page.locator('.viewer-container.viewer-in')).toBeVisible();await expect(page.locator('.viewer-canvas img')).toHaveAttribute('src','https://images.example.test/full-0.svg');await page.keyboard.press('Escape');await expect(page.locator('.viewer-container')).toHaveCount(0);
 await frame.evaluate(()=>{const old=document.querySelector('.tile-images');old.replaceWith(old.cloneNode(true));});await expect(frame.locator('[data-jhs-native-gallery]')).toHaveCount(1);await expect(frame.locator('[data-jhs-gallery-item]')).toHaveCount(6);
 await frame.evaluate(()=>{document.querySelectorAll('.tile-images img').forEach(image=>image.src='https://bad.example.test/missing.jpg');});await expect(frame.locator('.jhs-native-gallery-state')).toContainText('加载失败');await capture(page,info,`gallery-failed-${path}-${theme}`);
 await frame.evaluate(()=>{document.querySelectorAll('.tile-images img').forEach((image,i)=>image.src=`https://images.example.test/retry-${i}.svg`);});await expect(frame.locator('.jhs-native-gallery-state')).toHaveCount(0);
 await frame.evaluate(()=>{const a=document.createElement('a');a.className='tile-item screen-container';const image=document.createElement('img');image.src='https://images.example.test/long.svg';image.alt='长缩略图';a.append(image);document.querySelector('.tile-wrapper').append(a);});const long=frame.locator('.screen-container img');await long.evaluate(image=>image.decode());await long.scrollIntoViewIfNeeded();expect((await long.boundingBox()).height).toBeLessThanOrEqual(215);await long.click();await expect(page.locator('.viewer-container.viewer-in')).toBeVisible();await page.keyboard.press('Escape');await expect(page.locator('.viewer-container')).toHaveCount(0);
 }
 const recommendations=frame.locator('.native-recommendations .movie-list');await recommendations.scrollIntoViewIfNeeded();const grid=await recommendations.evaluate(root=>({columns:getComputedStyle(root).gridTemplateColumns.split(' ').length,overflow:[...root.querySelectorAll('.item,.video-title,.cover')].filter(node=>node.scrollWidth>node.clientWidth+2).map(node=>node.className),ratio:[...root.querySelectorAll('.cover img')].map(image=>image.getBoundingClientRect().width/image.getBoundingClientRect().height)}));await capture(page,info,`recommendations-${path}-${theme}`);
 if(before){for(const region of ['.native-recommendations','.native-suggestions']){await frame.locator(region+' .movie-list').scrollIntoViewIfNeeded();await capture(page,info,`recommendations-${region.slice(1)}-${path}-${theme}`);}}
 if(!before){expect(grid.columns).toBeGreaterThanOrEqual(2);if((await frame.evaluate(()=>innerWidth))<768)expect(grid.columns).toBe(2);expect(grid.overflow).toEqual([]);expect(grid.ratio.every(r=>Math.abs(r-1/.67)<.02)).toBe(true);
 for(const region of ['.native-recommendations','.native-suggestions']){const list=frame.locator(region+' .movie-list');await expect(list).toHaveAttribute('data-jhs-native-recommendations','true');await list.scrollIntoViewIfNeeded();await expect(list.locator('.video-title strong')).toHaveCount(6);for(const card of await list.locator('.item').all()){await expect(card.locator('.video-title')).toBeVisible();await expect(card.locator('.video-title strong')).toBeVisible();await expect(card.locator('.meta')).toBeVisible();await expect(card.locator('.score')).toBeVisible();const geometry=await card.evaluate(node=>{const title=node.querySelector('.video-title'),cover=node.querySelector('.cover');return {padding:getComputedStyle(node).padding,title:title.getBoundingClientRect().height,lineHeight:parseFloat(getComputedStyle(title).lineHeight),cover:cover.getBoundingClientRect().width,card:node.getBoundingClientRect().width,code:node.querySelector('strong').getBoundingClientRect().right <= title.getBoundingClientRect().right+1};});expect(geometry.code).toBe(true);expect(geometry.padding).toBe('8px');expect(geometry.title).toBeGreaterThan(geometry.lineHeight);expect(geometry.title).toBeLessThanOrEqual(geometry.lineHeight*3+1);expect(geometry.cover).toBeCloseTo(geometry.card-18,0);const colors=await card.evaluate(node=>({text:getComputedStyle(node.querySelector('.video-title')).color,expected:getComputedStyle(document.documentElement).getPropertyValue('--jhs-text-muted').trim(),surface:getComputedStyle(node).backgroundColor,background:getComputedStyle(document.documentElement).getPropertyValue('--jhs-surface-2').trim()}));const rgb=hex=>'rgb('+hex.slice(1).match(/../g).map(value=>parseInt(value,16)).join(', ')+')';expect(colors.text).toBe(rgb(colors.expected));expect(colors.surface).toBe(rgb(colors.background));}
 await capture(page,info,`recommendations-${region.slice(1)}-${path}-${theme}`);}await expect(frame.locator('[data-jhs-primary-list]')).toHaveCount(0);
 await frame.evaluate(()=>window.unsafeWindow.pluginManager.getBean('SettingPlugin').getRuntimeService('settings').patch({containerColumns:4,enableVerticalModel:'yes'}));
 const expectedColumns=await frame.evaluate(()=>innerWidth<768||window.unsafeWindow.pluginManager.getBean('SettingPlugin').getRuntimeService('profile').current()==='compact'?2:4);
 await expect.poll(()=>recommendations.evaluate(node=>getComputedStyle(node).gridTemplateColumns.split(' ').length)).toBe(expectedColumns);await expect(recommendations.locator('.cover img').first()).toHaveCSS('object-fit','cover');
 await frame.evaluate(()=>{const root=document.querySelector('.native-suggestions .movie-list');root.replaceWith(root.cloneNode(true));});await expect(frame.locator('.native-suggestions [data-jhs-native-recommendations]')).toHaveCount(1);await expect.poll(()=>frame.locator('.native-suggestions .movie-list').evaluate(node=>getComputedStyle(node).gridTemplateColumns.split(' ').length)).toBe(expectedColumns);}
 if(path==='iframe'){await page.keyboard.press('Escape');await expect(page.locator('.layui-layer')).toHaveCount(0);}
});
for(const theme of ['light','dark'])test(`import feedback and sibling cloud settings ${theme}`,async({page,context},info)=>{
 await boot(page,context,theme);await page.evaluate(()=>window.unsafeWindow.pluginManager.getBean('SettingPlugin').openSettingDialog('data-tools-panel'));const dialog=page.locator('.layui-layer').filter({has:page.locator('#saveBtn')});await expect(dialog.locator('#saveBtn')).toHaveAttribute('data-jhs-settings-ready','true');const preview=dialog.locator('#car-number-import-preview'),input=dialog.locator('#car-number-import'),confirm=dialog.locator('#confirm-car-number-import');await confirm.scrollIntoViewIfNeeded();await capture(page,info,`import-initial-${theme}`);
 if(!before){await expect(preview).toBeHidden();await expect(dialog.locator('#car-number-import-help')).toContainText('解析预览');await dialog.locator('#preview-car-number-import').click();await expect(preview).toContainText('请先填写番号');}
 await input.fill('ABC-1 abc-1 BAD');await dialog.locator('#car-number-import-status').selectOption('hasDown',{force:true});await dialog.locator('#preview-car-number-import').click();if(!before){await preview.locator('summary').click();await settleFeedback(page);await preview.scrollIntoViewIfNeeded();}await capture(page,info,`import-expanded-${theme}`);
 if(!before){await expect(preview.locator('dd')).toHaveText(['1','1','1']);await expect(preview.locator('li')).toHaveText(['ABC-1','BAD']);await confirm.click();await answerImportConfirmation(page,false);await expect(preview).not.toContainText('导入结果');await confirm.click();await answerImportConfirmation(page,true);await expect(preview).toContainText('导入结果');await input.fill('ABC-2');await expect(preview).toBeHidden();await expect(confirm).toBeDisabled();await expect(dialog.locator('#car-number-import-help')).toContainText('重新解析');await page.evaluate(()=>{const state=window.unsafeWindow.pluginManager.getBean('SettingPlugin').getRuntimeService('state');window.__restorePatch=state.patch;state.patch=async()=>{throw new Error('fixed-page write failure');};});await input.fill(Array.from({length:76},(_,i)=>`ERR-${i+1}`).join(' '));await dialog.locator('#preview-car-number-import').click();await confirm.click();await answerImportConfirmation(page,true);await expect(preview).toContainText('失败 76 条');await preview.locator('summary').click();await preview.scrollIntoViewIfNeeded();expect(await preview.locator('.jhs-import-detail-list').evaluate(node=>node.clientHeight)).toBeLessThanOrEqual(240);await settleFeedback(page);await capture(page,info,`import-failed-${theme}`);await page.evaluate(()=>window.unsafeWindow.pluginManager.getBean('SettingPlugin').getRuntimeService('state').patch=window.__restorePatch);}
 await clickSettingsCategory(dialog.locator('[data-panel="cloud-panel"]'));await capture(page,info,`cloud-${theme}`);
 if(!before){await expect(dialog.locator('#cloud-settings-catalog > section h4')).toHaveText(['通用设置','123 云盘','115']);await expect(dialog.locator('[data-jhs-cloud-group="115"] #one-one-five-state')).toHaveCount(1);await expect(dialog.locator('[data-jhs-cloud-group="123"] #enable123Offline')).toHaveCount(1);await expect(dialog.locator('#cloud-settings-catalog [data-jhs-setting]')).toHaveCount(10);}
});

test('115 login check is explicit, single-flight and cannot update a closed dialog',async({page,context},info)=>{
 test.skip(info.project.name!=='desktop-wide','one project covers request lifecycle');await boot(page,context,'light');await page.evaluate(()=>{const plugin=window.unsafeWindow.pluginManager.getBean('SettingPlugin');window.__loginCalls=0;plugin.getRuntimeService('offline').checkAccount=(_provider,{scope})=>{window.__loginCalls++;window.__loginScope=scope;return new Promise(resolve=>window.__loginResolve=resolve);};return plugin.openSettingDialog('cloud-panel');});const button=page.locator('#check-one-one-five-login');expect(await page.evaluate(()=>window.__loginCalls)).toBe(0);await button.click();await expect(button).toBeDisabled();await button.dispatchEvent('click');expect(await page.evaluate(()=>window.__loginCalls)).toBe(1);await page.keyboard.press('Escape');await expect(page.locator('#saveBtn')).toHaveCount(0);expect(await page.evaluate(()=>window.__loginScope.disposed)).toBe(true);await page.evaluate(()=>window.__loginResolve({authenticated:true}));await page.evaluate(()=>window.unsafeWindow.pluginManager.getBean('SettingPlugin').openSettingDialog('cloud-panel'));await expect(page.locator('#one-one-five-state')).toHaveText('未知');await expect(page.locator('#check-one-one-five-login')).toBeEnabled();
});

for(const theme of ['light','dark'])test(`JavBus host cover remains isolated ${theme}`,async({page,context},info)=>{
 await fulfillHostFixtures(context);await imageRoutes(context);await page.goto('https://www.javbus.com/ABC-123');await page.evaluate(()=>{const aside=document.createElement('aside');aside.id='host-cover-fixture';const cover=document.createElement('div');cover.className='cover';cover.style.width='120px';const image=document.createElement('img');image.src='https://images.example.test/cover-isolation.svg';image.style.width='120px';cover.append(image);aside.append(cover);document.querySelector('main').append(aside);});await page.locator('#host-cover-fixture img').evaluate(image=>image.decode());const previous=await page.locator('#host-cover-fixture img').boundingBox();await injectUserscriptRuntime(page,options(theme));const current=await page.locator('#host-cover-fixture img').boundingBox();expect(current.width).toBe(previous.width);expect(current.height).toBe(previous.height);await expect(page.locator('[data-jhs-native-gallery],[data-jhs-native-recommendations]')).toHaveCount(0);
});

test("settings search exits on category change and reveals invalid fields without erasing drafts", async ({page,context}, info) => {
 const errors = [];
 page.on("pageerror", error => errors.push(error.message));
 test.skip(!["desktop-wide", "mobile"].includes(info.project.name), "desktop and compact navigation");
 await boot(page, context, "light");
 await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog());
 const save = page.locator("#saveBtn"), search = page.locator("#jhs-settings-search");
 await expect(save).toHaveAttribute("data-jhs-settings-ready", "true");
 await search.fill("截图选择模式");
 await expect(page.locator("#resource-sources-panel")).toBeVisible();
 await expect(page.locator('input[name="screenshotMode"]').first()).toBeVisible();
 const contentLeft = (node) => node.getBoundingClientRect().left + parseFloat(getComputedStyle(node).paddingLeft);
 const left = selector => page.locator(selector).evaluate(contentLeft);
 await expect.poll(async () => Math.abs(await left(".jhs-setting-search-help") - await left("#resources-panel > .jhs-setting-body-inner"))).toBeLessThan(2);
 const panelLeft = await left("#resources-panel > .jhs-setting-body-inner");
 await search.fill("完全不存在的设置");
 await expect(page.getByText("没有找到匹配的设置")).toBeVisible();
 await expect.poll(async () => Math.abs(await left("#jhs-settings-search-empty") - panelLeft)).toBeLessThan(2);
 await page.getByRole("button", {name:"清除搜索"}).click();
 await expect(search).toHaveValue("");
 await search.fill("连续失败阈值");
 await page.locator("#circuitBreakerThreshold").fill("999");
 await clickSettingsCategory(page.locator('[data-panel="advanced-panel"]'));
 await expect(search).toHaveValue("");
 await expect(page.locator("#circuitBreakerThreshold")).toHaveValue("999");
 await search.fill("隐私遮罩");
 await save.click();
 await expect(search).toHaveValue("");
 await expect(page.locator("#circuitBreakerThreshold")).toBeFocused();
 await search.fill("站点连接");
 await search.press("Escape");
 await expect(search).toHaveValue("");
 await expect(save).toBeVisible();
 expect(errors).toEqual([]);
});

test("number import typing leaves the settings save and close state consistent", async ({page,context}, info) => {
 test.skip(info.project.name !== "desktop-wide", "one layout covers draft tracking");
 await boot(page, context, "light");
 await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog("data-tools-panel"));
 const save = page.locator("#saveBtn");
 await expect(save).toBeEnabled();
 await page.locator("#car-number-import").fill("ABC-123");
 await expect(save).toHaveAttribute("data-jhs-dirty-count", "0");
 await expect(page.locator("#discardSettingsBtn")).toBeHidden();
 await save.click();
 await expect(save).toBeEnabled();
 await page.keyboard.press("Escape");
 await expect(save).toHaveCount(0);
 await expect(page.getByText("放弃尚未保存的修改？")).toHaveCount(0);
});

test("media library toggles share the settings draft and the feature group reset", async ({ page, context }, info) => {
 test.skip(info.project.name !== "desktop-wide", "one settings layout covers shared draft state");
 await boot(page, context, "light");
 await page.evaluate(async () => {
  await window.settingsService.patch({ enableMediaLibrary: false, disabledPlugins: '["movie-lists"]' });
  window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog("advanced-panel");
 });
 const control = page.locator('.pm-toggle[data-plugin="media-library"]');
 const disabled = page.locator('.pm-toggle[data-plugin="movie-lists"]');
 const linked = page.locator('#media-connections-panel [data-jhs-setting="enableMediaLibrary"] input');
 await expect(page.locator("#saveBtn")).toBeEnabled();
 await expect(control).toHaveAttribute("type", "checkbox");
 await expect(control).not.toBeChecked();
 await expect(disabled).not.toBeChecked();
 await control.check();
 await expect(control).toBeChecked();
 await expect(linked).toBeChecked();
 await page.locator("#advanced-panel .jhs-reset-setting-group").click();
 await expect(disabled).toBeChecked();
 await page.locator("#discardSettingsBtn").click();
 await expect(disabled).not.toBeChecked();
 await expect(control).not.toBeChecked();
 await expect(linked).not.toBeChecked();
});

test("the resources reset restores built-in URLs and version counts reject blank values", async ({ page, context }, info) => {
 test.skip(info.project.name !== "desktop-wide", "one settings layout covers default and validation behavior");
 await boot(page, context, "light");
 const defaults = await page.evaluate(async () => {
  await window.settingsService.patch({ av123Url: "https://123av.example.test" });
  const plugin = window.unsafeWindow.pluginManager.getBean("SettingPlugin");
  plugin.openSettingDialog("resources-panel");
  const movie = plugin.getRuntimeService("movie");
  return ["missAvUrl","jableUrl","avgleUrl","javTrailersUrl","av123Url","javDbUrl","javBusUrl","supJavUrl"].map(key => {
   const { siteId } = plugin.getFormDependencies().settingsRegistry.list().find(item => item.key === key);
   return [key, movie.externalSiteOrigin(siteId)];
  });
 });
 const save = page.locator("#saveBtn"), search = page.locator("#jhs-settings-search");
 await expect(save).toHaveAttribute("data-jhs-settings-ready", "true");
 await expect(page.locator("#av123Url")).toHaveValue("https://123av.example.test");
 await page.locator("#resources-panel .jhs-reset-setting-group").click();
 for (const [field, value] of defaults) {
  expect(value).toMatch(/^https?:\/\//);
  await expect(page.locator("#" + field)).toHaveValue(value);
 }
 for (const name of ["ProjectJav", "JavFree"]) {
  const card = page.locator(".jhs-resource-card").filter({ has: page.getByText(name, { exact: true }) });
  await expect(card).toHaveCount(1);
  await expect(card.getByRole("button", { name: "测试", exact: true })).toHaveCount(0);
 }
 for (const [label, id] of [["最近版本份数","webDavSyncKeepCount"], ["每日版本保留天数","webDavSyncHistoryDays"]]) {
  await search.fill(label);
  const field = page.locator("#" + id), previous = await field.inputValue();
  await field.fill("");
  await search.fill("隐私遮罩");
  await save.click();
  await expect(search).toHaveValue("");
  await expect(page.locator("#data-panel")).toBeVisible();
  await expect(field).toBeFocused();
  expect(await field.evaluate(node => node.validity.valueMissing)).toBe(true);
  await field.fill(previous);
 }
});
