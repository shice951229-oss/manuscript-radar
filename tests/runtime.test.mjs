import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {canCheck, isOriginAllowed, allowsPlatformLogin, isOrcidUrl} from '../lib/constants.js';
import {MAINSTREAM_JOURNALS, JOURNAL_CATEGORIES} from '../data/journals.js';
import {PRESET_PAPERS} from '../data/presets.js';
import {KEY as RELEASE_KEY, RELEASE_ALARM} from '../lib/releases.js';

const manifest = JSON.parse(await readFile(new URL('../manifest.json',import.meta.url),'utf8'));
const calls = { network: 0, newTabs: 0, openedParsers: 0, messages: 0 };
let local = {};
const event = () => ({
  addListener(handler) { this.handler = handler; },
  dispatch(...args) { return this.handler(...args); },
});
const alarms = new Map();
let parserPresent = false;
let failOpen = false;
const api = globalThis.chrome = {
  runtime: {
    id: 'local-test',
    getManifest: () => manifest,
    onInstalled: event(), onStartup: event(), onMessage: event(),
    getContexts: async () => parserPresent ? [{contextType:'OFFSCREEN_DOCUMENT'}] : [],
    async sendMessage(msg) {
      assert.equal(msg.target,'offscreen');
      assert.equal(msg.type,'parse-html');
      assert.equal(parserPresent,true);
      calls.messages++;
      // Only test the service-worker wiring here. The actual DOM parser is
      // exercised by the WebKit integration tests in a temporary profile.
      return {ok:true, result:{items:[{manuscriptId:'TEST-MR-001',status:'Under Review'}]}};
    }
  },
  offscreen: {
    async createDocument(info) {
      ++calls.openedParsers;
      if (failOpen) throw new Error('simulated document unavailable');
      assert.equal(info.url,'offscreen.html');
      assert.deepEqual(info.reasons,['DOM_PARSER']);
      parserPresent=true;
    }
  },
  storage:{local:{
    async get(keys){
      if (typeof keys==='string') keys=[keys];
      return structuredClone(Object.fromEntries((keys??Object.keys(local)).filter(k=>k in local).map(k=>[k,local[k]])));
    },
    async set(patch){ Object.assign(local, structuredClone(patch)); },
    async remove(k){delete local[k];}
  }},
  tabs:{async create(){calls.newTabs++; throw new Error('unexpected tab');}},
  alarms: {
    onAlarm: event(),
    async clear(name){alarms.delete(name);},
    async create(name,details){alarms.set(name,details);}
  },
  action: {async setBadgeText(){}}
};
globalThis.fetch=async()=>{calls.network++;throw new Error('unexpected network request');};
const store=await import('../lib/store.js');
const vault=await import('../lib/vault.js');
await import('../background.js');
const request = (type,params={})=>new Promise((resolve,reject)=>{
  const kept=api.runtime.onMessage.dispatch({type,...params},{id:api.runtime.id},resolve);
  if(!kept) reject(new Error('No message handler for '+type));
});
const getState=async()=> (await request('get-state')).state;
test('fresh install is empty, manual, and makes no web requests', async()=>{
  await api.runtime.onInstalled.dispatch();
  const s=await getState();
  assert.equal(s.papers.length,0);
  assert.equal(s.accounts.length,0);
  assert.equal(s.settings.intervalMinutes,0);
  assert.equal(s.meta.version,manifest.version);
  assert.equal(alarms.size,0);
  const {result}=await request('run-check');
  assert.equal(result.ok,0);
  assert.equal(result.failed,0);
  assert.equal((await getState()).meta.lastFullCheckAt,null);
  assert.equal(calls.network+calls.newTabs,0);
});
test('storage initialization preserves records even if metadata is missing',async()=>{
  local={mr_papers:[{id:'old',journal:'Local',status:'With Editor'}], mr_accounts:[{id:'old-acc',type:'em'}], mr_logs:[{message:'keep'}], mr_settings:{intervalMinutes:720}};
  await api.runtime.onStartup.dispatch();
  const state=await getState();
  assert.equal(state.papers[0].id,'old');
  assert.equal(state.accounts[0].id,'old-acc');
  assert.equal(state.logs[0].message,'keep');
  assert.equal(alarms.get('mr-auto-check').periodInMinutes,720);
  await assert.rejects(store.loadExamples(),/空白/);
  await request('save-settings',{settings:{intervalMinutes:0}});
  assert.equal(alarms.size,0);
});
test('sample records never enter silent fetch or a background tab',async()=>{
  local={};
  await store.ensureSeeded();
  await store.loadExamples();
  assert.equal((await getState()).papers.length,6);
  assert.equal((await getState()).accounts.length,6);
  assert.ok(PRESET_PAPERS.every(p=>!canCheck(p)));
  await request('run-check');
  const single=await request('run-check',{paperIds:['demo-p1']});
  assert.match(single.result.errors[0].error,/示例/);
  assert.equal(calls.network+calls.newTabs,0);
});
test('an obsolete alarm cannot restart a disabled check',async()=>{
  local={};
  await store.ensureSeeded();
  await store.addPaper({journal:'Synthetic',status:'With Editor',checkUrl:MAINSTREAM_JOURNALS[0].url});
  await api.alarms.onAlarm.dispatch({name:'mr-auto-check'});
  assert.equal(calls.network+calls.newTabs,0);
});
test('empty or malformed retry selections never run the whole collection',async()=>{
  const before=structuredClone(local);
  for(const paperIds of [[],null,'wrong',{}]){
    const response=await request('run-check',{paperIds});
    assert.equal(response.result.ok,0);
    assert.equal(response.result.failed,0);
  }
  assert.deepEqual(local,before);
  assert.equal(calls.network+calls.newTabs,0);
  assert.deepEqual((await request('check-progress')).activePaperIds,[]);
});
test('failed read keeps history; a successful unchanged read clears only its own error',async()=>{
  const [first]=local.mr_papers;
  const second=await store.addPaper({journal:'Second local example',status:'Submitted to Journal'});
  await store.recordPaperError(first.id,'previous');
  await store.recordPaperError(second.id,'preserve');
  const saved=structuredClone(local.mr_papers.find(p=>p.id===second.id));
  const success=await store.recordPaperStatus(first.id,{status:first.status});
  assert.equal(success.changed,false);
  assert.deepEqual(success.paper.history,first.history);
  assert.equal(success.paper.lastCheckError,null);
  assert.deepEqual(local.mr_papers.find(p=>p.id===second.id),saved);
});
test('unsupported pages and paused papers are skipped',async()=>{
  assert.ok(!canCheck({stage:'paused',checkUrl:'https://www.editorialmanager.com/'}));
  for(const url of ['https://example.invalid/','http://orcid.org/','https://orcid.org:8443/','https://user@orcid.org/','javascript:void(0)','']) assert.equal(isOriginAllowed(url),false);
});
test('all journal URLs are covered by the manifest and platform list',()=>{
  assert.equal(MAINSTREAM_JOURNALS.length,104);
  assert.equal(JOURNAL_CATEGORIES.length,8);
  for(const {url} of MAINSTREAM_JOURNALS) {
    assert.ok(isOriginAllowed(url),url);
    const host = new URL(url).hostname;
    assert.ok(manifest.host_permissions.some(pattern=>{
      const allowed=pattern.slice('https://'.length,-2);
      return host===allowed || (allowed.startsWith('*.') && (host.endsWith(allowed.slice(1)) || host===allowed.slice(2)));
    }),url);
  }
  assert.equal(manifest.optional_host_permissions,undefined);
  assert.ok(!manifest.host_permissions.includes('<all_urls>'));
});
test('ORCID and journal login forms cannot be interchanged',()=>{
  const em='https://www.editorialmanager.com/sample/';
  const orcid='https://orcid.org/signin';
  const wiley='https://authors.wiley.com/';
  assert.equal(isOrcidUrl(orcid),true);
  assert.equal(isOrcidUrl(em+'?next=orcid.org'),false);
  assert.equal(allowsPlatformLogin('orcid',em,em),false);
  assert.equal(allowsPlatformLogin('generic',em,orcid),false);
  assert.equal(allowsPlatformLogin('em',em,wiley),false);
  assert.equal(allowsPlatformLogin('em',em,em+'login.ashx'),true);
  assert.equal(allowsPlatformLogin('generic',em,wiley),false);
  assert.equal(allowsPlatformLogin('wiley',wiley,'https://wiley.scienceconnect.io/'),true);
});
test('parallel requests create one offscreen document and reuse it', async()=>{
  const results=await Promise.all(Array.from({length:4},()=>request('check-parser')));
  assert.ok(results.every(r=>r.ok && r.mode==='offscreen'));
  assert.equal(calls.openedParsers,1);
  await request('check-parser');
  assert.equal(calls.messages,5);
  assert.equal(calls.openedParsers,1);
});
test('transient parser startup error allows retry and reports missing APIs',async()=>{
  parserPresent=false;
  failOpen=true;
  const failed=await request('check-parser');
  assert.equal(failed.ok,false);
  failOpen=false;
  assert.ok((await request('check-parser')).ok);
  const original=api.offscreen;
  api.offscreen=null;
  assert.match((await request('check-parser')).error,/解析环境/);
  api.offscreen=original;
});
test('transfers do not inherit a previous portal or sign-in by default in the UI',async()=>{
  local={};
  await store.ensureSeeded();
  const first=await store.addPaper({journal:'A',status:'Rejected',checkUrl:'https://authors.wiley.com',accountId:'saved'});
  const next=await store.transferPaper(first.id,{newJournal:'B',newAccountId:'',newUrl:'',reason:'Rejected'});
  assert.equal(next.checkUrl,'');
  assert.equal(next.accountId,'');
  assert.equal(next.transferChain[0].journal,'A');
  assert.ok(!canCheck(next));
});
test('invalid backup and missing passphrase never overwrite tracked papers',async()=>{
  const before=structuredClone(local);
  await assert.rejects(store.importFullBackup('{"app":"manuscript-radar"}',''),/格式/);
  await assert.rejects(store.importFullBackup('{"app":"manuscript-radar","secrets":{},"accounts":[],"papers":[]}',''),/密码/);
  assert.deepEqual(local,before);
});
test('unreadable stored ciphertext is preserved',async()=>{
  local.mr_vault_enc={v:1};
  const before=structuredClone(local);
  await assert.rejects(vault.setAccountSecret('tmp',{username:'demo',password:'fake'}),/不完整/);
  await assert.rejects(vault.deleteAccountSecret('tmp'),/不完整/);
  assert.deepEqual(local,before);
});
test('release dispatch, alarms and settings stay separate from manuscript activity',async()=>{
  const original = structuredClone(local);
  const now = Date.now();
  local[RELEASE_KEY] = {tag:'v99.0.1',attemptedAt:now,checkedAt:now,packages:['Windows']};
  const result = await request('release',{action:'auto'});
  assert.ok(result.ok && result.update.show);
  assert.equal(result.update.installed,manifest.version);
  assert.ok(alarms.has(RELEASE_ALARM) && !alarms.has('mr-auto-check'));
  await api.alarms.onAlarm.dispatch({name:RELEASE_ALARM});
  assert.equal((await request('release',{action:'enabled',value:false})).update.enabled,false);
  assert.ok(!alarms.has(RELEASE_ALARM));
  await api.alarms.onAlarm.dispatch({name:RELEASE_ALARM});
  assert.equal((await request('release',{action:'unknown'})).ok,false);
  delete local[RELEASE_KEY];
  assert.deepEqual(local,original);
});
test('the Wiley worker updates only the selected record, and never changes history on a verification prompt', async t=>{
  const tabs=api.tabs, original=local;
  t.after(()=>{api.tabs=tabs; delete api.scripting; local=original;});
  local={};
  await store.ensureSeeded();
  const checkUrl='https://authors.wiley.com/dashboard';
  const current=await store.addPaper({journal:'Sample A',status:'With Editor',platform:'wiley',checkUrl,manuscriptId:'T-100'});
  const other=await store.addPaper({journal:'Sample B',status:'Under Review',platform:'wiley',checkUrl,manuscriptId:'T-101'});
  await store.recordPaperError(current.id,'previous');
  const before=structuredClone(local.mr_papers.find(p=>p.id===other.id));
  const tab={id:77,status:'complete',url:'about:blank'};
  const removed=[];
  let phase='records';
  api.tabs={
    create:async options=>{assert.equal(options.active,false);return tab;},
    get:async id=>{assert.equal(id,tab.id);return tab;},
    update:async (id,{url})=>{assert.equal(url,checkUrl);tab.url=url;return tab;},
    remove:async id=>{removed.push(id);},
  };
  api.scripting={executeScript:async ({func,args})=>{
    if (func.name==='wileyPage') {
      assert.deepEqual(args,['inspect']);
      return [{result:phase}];
    }
    assert.equal(func.name,'wileyRecords');
    assert.deepEqual(args,['T-100','']);
    return [{result:[{manuscriptId:'T-100',status:'Under Review'}]}];
  }};
  const select=()=>request('run-check',{paperIds:[current.id]});
  const first=await select();
  assert.equal(first.result.ok,1);
  const saved=structuredClone(local.mr_papers.find(p=>p.id===current.id));
  assert.equal(saved.status,'Under Review');
  assert.equal(saved.lastCheckError,null);
  phase='challenge';
  const second=await select();
  assert.equal(second.result.failed,1);
  const held=local.mr_papers.find(p=>p.id===current.id);
  assert.match(held.lastCheckError,/安全验证/);
  assert.equal(held.status,saved.status);
  assert.deepEqual(held.history,saved.history);
  assert.deepEqual(local.mr_papers.find(p=>p.id===other.id),before);
  assert.deepEqual(removed,[77,77]);
  assert.equal((await getState()).meta.lastFullCheckAt,null);
});
test('only authorized local work was performed',()=>{
  assert.equal(calls.network+calls.newTabs,0);
});

import {findMatchingItem} from '../lib/normalize.js';
test('the only record in a different session is not enough to claim a match',()=>{
  const journal='Test journal';
  const candidate={title:'Independent example', manuscriptId:'TEST-02-001'};
  assert.equal(findMatchingItem({journal,title:journal},[candidate]),null);
  assert.equal(findMatchingItem({journal,title:'Unrelated text'},[candidate]),null);
  assert.equal(findMatchingItem({journal,title:candidate.title,manuscriptId:'TEST-02-002'},[candidate]),null);
  assert.equal(findMatchingItem({journal,title:candidate.title},[candidate]),candidate);
  assert.equal(findMatchingItem({journal,title:candidate.title},[candidate,{...candidate,manuscriptId:''}]),null);
});
test('manuscript ID, revision and Snapp internal identifiers',()=>{
  const record = {manuscriptId:'TEST-MR-001R2',title:'A unique study title'};
  assert.equal(findMatchingItem({manuscriptId:' test-mr-001R2 '},[record]),record);
  assert.equal(findMatchingItem({manuscriptId:'TEST-MR-001'},[record]),record);
  const snapp={...record,manuscriptId:'00000000-0000-0000-0000-000000000000'};
  assert.equal(findMatchingItem({...record,platform:'snapp'},[snapp]),snapp);
});

test('Snapp checks only the chosen paper, with no cross-account logout on server errors', async t => {
  const {tabs, runtime, windows} = api;
  const created = [], removed = [];
  t.after(()=>{api.windows=windows;});
  api.windows={getAll:async()=>[{id:41,focused:true}]};
  const previous = local, send = runtime.sendMessage;
  t.after(()=>{api.tabs=tabs; delete api.scripting; local=previous;runtime.sendMessage=send;});
  local={};
  await store.ensureSeeded();
  const manuscriptId='ffffffff-1111-2222-3333-000000000000';
  const checkUrl='https://submission.springernature.com/submission-details/'+manuscriptId;
  const chosen=await store.addPaper({journal:'Test journal',checkUrl,manuscriptId,platform:'snapp',status:'With editor'});
  const different=await store.addPaper({journal:'Separate journal',checkUrl:checkUrl.replace('ffffffff','00000000'),platform:'snapp',status:'Submitted'});
  const before=structuredClone(local.mr_papers.find(p=>p.id===different.id));
  const tab={id:94,status:'complete',url:'about:blank'};
  let phase='unavailable', reads=0;
  const visits=[];
  api.tabs={
    create:async options=>{created.push(options);return tab;}, get:async()=>tab, remove:async id=>{removed.push(id);},
    update:async(id,{url})=>{visits.push(url);tab.url=url;return tab;},
  };
  api.scripting={executeScript:async({func,args})=>{
    if(func.name==='snappPage'){
      assert.deepEqual(args,['inspect']);
      return [{result:phase}];
    }
    assert.equal(func.name,'extractFullHtmlSnapshot');
    assert.equal(phase,'portal');
    return [{result:{html:'fixture',url:checkUrl}}];
  }};
  runtime.sendMessage=async request=>{
    assert.equal(request.platform,'snapp');
    assert.equal(request.url,checkUrl);
    reads++;
    return {ok:true,result:{items:[{manuscriptId,status:'Peer review — invited 5 reviewer(s)'}]}};
  };
  const single=()=>request('run-check',{paperIds:[chosen.id]});
  const fail=await single();
  assert.equal(fail.result.failed,1);
  const error=local.mr_papers.find(p=>p.id===chosen.id);
  assert.match(error.lastCheckError,/Application Unavailable/);
  assert.equal(error.status,'With editor');
  assert.equal(reads,0);
  phase='portal';
  const done=await single();
  assert.equal(done.result.ok,1);
  const saved=local.mr_papers.find(p=>p.id===chosen.id);
  assert.equal(saved.status,'Peer review — invited 5 reviewer(s)');
  assert.equal(saved.stage,'review');
  assert.equal(saved.lastCheckError,null);
  assert.equal(reads,1);
  assert.deepEqual(visits,[checkUrl,checkUrl]);
  assert.equal(created.length,2);
  for(const tabOptions of created)assert.deepEqual(tabOptions,{url:'about:blank',windowId:41,active:false});
  assert.deepEqual(removed,[94,94]);
  assert.deepEqual(local.mr_papers.find(p=>p.id===different.id),before);
  assert.equal(local.mr_meta.lastFullCheckAt,null);
});

test('an EM folder can be read directly without opening another window or requesting unrelated folders',async t=>{
  const prev=local, fetchOriginal=globalThis.fetch, parse=api.runtime.sendMessage;
  t.after(()=>{local=prev;globalThis.fetch=fetchOriginal;api.runtime.sendMessage=parse;});
  local={};await store.ensureSeeded();
  const base='https://www.editorialmanager.com/demo/';
  const selected=await store.addPaper({journal:'Sample',platform:'em',checkUrl:base+'default2.aspx',
    manuscriptId:'SAMPLE-123',status:'With Editor'});
  const urls=[];
  globalThis.fetch=async url=>{
    urls.push(url);
    return {ok:true,status:200,url,text:async()=>'<main></main>'};
  };
  api.runtime.sendMessage=async req=>{
    if(req.url===base+'default2.aspx')return {ok:true,result:{isMenu:true,folders:[
      {label:'Submissions with a Decision (1)',url:base+'decisions.aspx'},
      {label:'Submissions Being Processed (1)',url:base+'../other/page.aspx'},
      {label:'Submissions Being Processed (1)',url:base+'active.aspx'},
    ]}};
    return {ok:true,result:{foundTable:true,items:[{manuscriptId:'SAMPLE-123',status:'Under Review'}]}};
  };
  const result=await request('run-check',{paperIds:[selected.id]});
  assert.equal(result.result.silentOk,1);
  assert.equal(local.mr_papers[0].status,'Under Review');
  assert.deepEqual(urls,[base+'default2.aspx',base+'active.aspx']);
});
