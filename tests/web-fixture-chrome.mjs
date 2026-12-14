import { createRequire } from 'node:module';
import {readFile} from 'node:fs/promises';
const {chromium} = createRequire(process.cwd()+'/deepseek-harness/apps/web/package.json')('playwright');
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
let login;
for(let i=0;i<35;i++) {
 const log=await readFile('/tmp/plan35-fixture-host.log','utf8');
 login=log.match(/http:\/\/127\.0\.0\.1:3107[^\s\u001b]*/g)?.find(url => url.includes('token'));
 if (login) break;
 await delay(400);
}
if(!login) throw Error('Host 未输出带 owner 凭据的启动地址');
const browser=await chromium.launch({channel:'chrome'});
try {
 const context=await browser.newContext();
 const page=await context.newPage();
 await page.goto(login.replace(':3107', ':5603'));
 await context.addCookies([{name:'lowcode_probe',value:process.env.LOWCODE_EDITOR_TOKEN,domain:'127.0.0.1',path:'/api'}]);
 await page.goto('http://127.0.0.1:5603/?remote');
 const frame=page.frameLocator('iframe');
 await frame.locator('#read').click({timeout:15000});
 await page.locator('#session-id').fill('plan35-probe-session');
 await page.locator('#app-id').fill('plan35-probe');
 await page.locator('#editor-id').fill('plan35-browser');
 await page.locator('#connect').click();
 await page.locator('#send:enabled').waitFor({timeout:20000});
 await page.locator('#prompt').fill('probe');
 await page.locator('#send').click();
 if(process.env.LOWCODE_WEB_FIXTURE==='cancel') {
   await frame.locator('#insert:enabled').waitFor({timeout:12000});
   await page.locator('#host-cancel').click();
   await page.waitForFunction(() => document.querySelector('#events').innerText.includes('"type":"cancel","callId":"plan35-host-first"'));
   await frame.locator('#insert:disabled').waitFor();
   await frame.locator('#read').click();
   const outline=JSON.parse(await frame.locator('#result').innerText()).outline;
   if(outline[0].children.length) throw Error('Draft changed after cancellation');
   console.log('Chrome received Host cancel for plan35-host-first; confirmation disabled, draft empty');
 } else {
   await page.waitForFunction(() => document.querySelector('#events').innerText.includes('已进入 continued'));
   await page.waitForFunction(() => document.querySelector('#events').innerText.split('\n').some(line => line.includes('tool/result') && line.includes('plan35-timed-question')), null, {timeout:15000});
   await page.locator('#question-id').fill('plan35-timed-question');
   await page.locator('#question-answer').fill(JSON.stringify({answers:[{id:'direction',selected:[],custom:'plan35-browser-answer'}]}));
   const result=page.waitForResponse(response=>response.url().includes('userQuestions/answer'));
   await page.locator('#answer').click();
   const body=await (await result).json();
   if(body.result?.value!==true) { console.log((await page.locator("#events").innerText()).split("\n").filter(line=>line.includes("\"type\":\"tool/")).join("\n")); throw Error(JSON.stringify(body)); }
   await page.waitForFunction(() => document.querySelector('#events').innerText.includes('已收到测试回答'));
   console.log('Chrome non-owner answer accepted and next model response shown');
 }
} finally {await browser.close();}
