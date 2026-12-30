import manifest from '../../dory.manifest.json' with { type: 'json' };
import { test, expect } from '@playwright/test';

for (const web of [true, false]) {
    for (const [locale, save] of [
        ['zh', '保存'],
        ['en', 'Save'],
        ['ja', '保存'],
        ['es', 'Guardar'],
    ]) {
        test((web ? 'Web' : 'Desktop') + ' ' + locale + ' binds the selected Hash field and version', async ({ page }) => {
            const origin = 'http://127.0.0.1:7304';
            // Exercise both SDK handshakes without starting a Dory account or writing to Redis.
            await page.route(origin + '/**', route => {
                const path = new URL(route.request().url()).pathname;
                const webBase = '/dory-app/' + manifest.id + '/' + manifest.version + '/';
                const frame = web ? webBase : '/desktop/';
                if (path !== '/') {
                    const relative = path.startsWith(webBase) ? path.slice(webBase.length) : path.replace(/^\/(desktop\/)?/, '');
                    return route.fulfill({ path: '.dory/build/frontend/out/' + relative });
                }
                return route.fulfill({
                    contentType: 'text/html',
                    body: `<script>
 addEventListener("message",event=>{
 if(event.data.type!=='dory:hello')return;
 let port=event.ports[0], task=null, ttlSeconds=-1, expiresAt=-1;
 if(!port){
 const channel=new MessageChannel();
 port=channel.port1;
 event.source.postMessage({type:"dory:connect",apiVersion:2},"*",[channel.port2]);
 }
 port.onmessage=({data:{id,method,params}})=>{
 const replies={
 redisPage:{pattern:"*",db:0,cursor:null,rows:[{key:"user:1001",type:"hash",ttlSeconds}]},
 redisValue:{type:"hash",version:"abc",expiresAt,items:[{field:"level",value:"normal"}]},
 pluginTask:{task}
 };
 if(method==="pluginTask"&&params.op==="change")window.last=params.change;
 if(method==="pluginTask"&&params.op==="prepare"){
 window.plan=params.plan;
 task={id:"batch",status:"ready",action:"expire",selector:params.plan.selector,options:params.plan.options,total:1,end:1,offset:0,items:[]};
 }
 if(method==="pluginTask"&&params.op==="confirm"){
 ttlSeconds=3600;expiresAt=Date.now()+3600000;
 task={...task,status:"done",offset:1,success:1};
 }
 const context={connectionName:"Local",locale:"${locale}",theme:"${web ? 'dark' : 'light'}"};
 port.postMessage({id,result:method==="getContext"?context:replies[method==="pluginTask"?method:params.method]});
 };
 });
 </script><iframe width="1150" height="720" src="${frame}index.html#dory-nonce=12345678-1234-1234-1234-123456789012"></iframe>`,
                });
            });
            await page.goto(origin);
            const frame = page.frameLocator('iframe');
            await frame.getByText('user:1001', { exact: true }).click();
            if (locale === 'en') {
                await frame.locator('.browser .dory-select').click();
                await frame.getByRole('option', { name: 'hash', exact: true }).click();
                await frame.getByText('Batch', { exact: true }).click();
                await frame.locator('.drawer .dory-select').first().click();
                await frame.getByRole('option', { name: /All matches/ }).click();
                await frame.getByText('Preview', { exact: true }).click();
                await expect(frame.getByText(/Confirm batch/)).toBeVisible();
                await expect(frame.locator('.drawer code').first()).toContainText('TYPE hash');
                expect(await page.evaluate(() => Reflect.get(window, 'plan'))).toEqual({
                    action: 'expire',
                    selector: { pattern: '*' },
                    options: { type: 'hash', seconds: 3600 },
                });
                await frame.getByText(/Confirm batch/).click();
                await expect(frame.locator('.browser .row')).toContainText('3600s');
                await expect(frame.locator('article .bar').first()).not.toContainText('∞');
                await frame.getByText('×', { exact: true }).click();
            }
            await frame.getByText('normal', { exact: true }).click();
            await frame.locator('textarea').fill('VIP');
            await frame.getByText(save, { exact: true }).click();
            await expect
                .poll(() => page.evaluate(() => Reflect.get(window, 'last')))
                .toEqual({
                    method: 'update',
                    params: { table: 'keys', id: 'user:1001', version: 'abc', values: { op: 'set', field: 'level', value: 'VIP' } },
                });
        });
    }
}
