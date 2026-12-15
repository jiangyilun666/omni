const path=require('node:path');const {chromium}=require('playwright-core');
const { requireChrome } = require('./chrome.cjs');
async function dismissSplash(page) {
  // The boot splash is a real DOM node that leaves after its 800ms beat (or as soon as
  // anything is pressed). Automation must dismiss it explicitly, otherwise every
  // screenshot is a picture of the splash.
  await page.evaluate(() => window.__omniSplashLeave?.()).catch(() => {});
  await page.waitForFunction(() => !document.getElementById('splash'), null, { timeout: 5000 }).catch(() => {});
}
const CHROME = requireChrome();
const OUT = process.env.OMNI_SHOTS || path.join(__dirname, '..', 'docs', 'shots');
const BASE = process.env.OMNI_URL || 'http://127.0.0.1:4741';
const ROUTES=[['chat',{}],['history',{}],['search',{}],['tasks',{}],['task',{id:'task-0001'}],['approvals',{}],['agents',{}],['workbench',{id:'agent-maya'}],['flows',{}],['observability',{}],['memory',{}],['skills',{}],['credentials',{}],['settings',{}],['help',{}],['backups',{}],['developer',{}],['org',{}]];
(async()=>{
const b=await chromium.launch({executablePath:CHROME,headless:true,args:['--no-sandbox']});
const p=await (await b.newContext({viewport:{width:1440,height:900}})).newPage();
const problems=[];
p.on('pageerror',e=>problems.push(`[pageerror] ${e.message}`));
p.on('console',m=>{if(m.type()==='error')problems.push(`[console] ${m.text()}`);});
await p.goto(BASE,{waitUntil:'load'});await p.waitForTimeout(1200);
for(const [route,params] of ROUTES){
  await p.evaluate(([r,pa])=>window.__omni.navigate(r,pa),[route,params]);
  // Routes are lazy: wait for real content instead of a fixed delay, otherwise the
  // skeleton is measured as "blank" on a cold visit.
  await p.waitForFunction(() => (document.querySelector('.app__main')?.innerText ?? '').trim().length > 20, null, { timeout: 5000 }).catch(() => undefined);
  await p.waitForTimeout(120);
  const text=await p.evaluate(()=>document.querySelector('.app__main')?.innerText?.slice(0,80) || '');
  const empty=text.trim().length===0;
  console.log((empty?'EMPTY ':'ok    ')+route+' :: '+text.replace(/\n/g,' / ').slice(0,70));
  if(empty) problems.push(`${route} rendered nothing`);
  // A route whose content overflows must be scrollable. This is the regression guard for
  // the bug where the route-transition wrapper clipped every page that did not own its own
  // scroller (credentials and memory could not be wheel-scrolled at all).
  const scroll = await p.evaluate(() => {
    const el = document.querySelector('.page-enter > *');
    if (!el) return { ok: true };
    const overflows = el.scrollHeight > el.clientHeight + 2;
    if (!overflows) return { ok: true };
    const before = el.scrollTop;
    el.scrollTop = 400;
    const moved = el.scrollTop > before;
    el.scrollTop = before;
    return { ok: moved || getComputedStyle(el).overflowY === 'visible', overflowY: getComputedStyle(el).overflowY, scrollH: el.scrollHeight, clientH: el.clientHeight };
  });
  if (scroll.ok === false) problems.push(`${route} overflows but cannot scroll (overflow-y: ${scroll.overflowY}, ${scroll.scrollH} > ${scroll.clientH})`);
}
// screens not covered by the roadmap shots
await p.evaluate(()=>window.__omni.navigate('backups'));await p.waitForTimeout(500);
await p.screenshot({path:path.join(OUT,'40-backups.png')});
await p.evaluate(()=>window.__omni.navigate('org'));await p.waitForTimeout(400);
await p.screenshot({path:path.join(OUT,'41-organization.png')});
await p.evaluate(()=>window.__omni.setSettings({onboarded:false}));await p.waitForTimeout(600);
await p.screenshot({path:path.join(OUT,'42-onboarding.png')});
await p.evaluate(()=>{window.__omni.dismissOnboarding();window.__omni.setUi({searchQuery:'maya'});window.__omni.navigate('search');});
await p.waitForTimeout(500);
await p.screenshot({path:path.join(OUT,'43-search-results.png')});
console.log(problems.length?'PROBLEMS:\n'+problems.join('\n'):'PROBLEMS: none');
await b.close();process.exit(problems.length?1:0);})();
