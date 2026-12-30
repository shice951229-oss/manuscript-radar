import test from 'node:test';
import assert from 'node:assert/strict';
import { connectEmOrcid, emSite, sameEmSite, isEmReturn, verifyEmCallback, trackEmChildren } from '../lib/em-login.js';
import { inspectEmLogin, readEmCallback } from '../content/em-login.js';
import { getPageAuthState } from '../content/autofill.js';
import { findMatchingItem } from '../lib/normalize.js';

const base = 'https://www.editorialmanager.com/demo/';
const paperUrl = base + 'default2.aspx';
const popupUrl = base + 'DotNetPopUps/OrcidPopUp.aspx?authenticate=1';
const expectedId = '0000-0000-0000-000X';
const response = { authenticated: true, orcidId: expectedId };

test('EM login is limited to the bound HTTPS origin and journal', () => {
  const site = emSite(paperUrl);
  assert.equal(site.code, 'demo');
  assert.ok(sameEmSite(base + 'login.ashx', site));
  assert.ok(isEmReturn(popupUrl.replace('demo','DEMO'), site));
  for (const raw of [popupUrl.replace('demo','other'),popupUrl.replace('demo','demo2'),
    popupUrl.replace('www.','id.'),popupUrl.replace('https','http'),popupUrl.replace('www.','u@www.'),
    popupUrl.replace('editorialmanager.com','editorialmanager.com.invalid'),
    base+'other.aspx?url='+popupUrl,'https://orcid.org/signin','bad']) assert.ok(!isEmReturn(raw,site));
});

test('only an affirmative callback with a matching ORCID is accepted', () => {
  assert.deepEqual(verifyEmCallback(response,expectedId),response);
  assert.equal(verifyEmCallback({authenticated:'false',orcidId:expectedId},expectedId),null);
  assert.throws(()=>verifyEmCallback({error:true,...response},expectedId),/未接受/);
  assert.throws(()=>verifyEmCallback({...response,orcidId:'arbitrary'},expectedId),/不符/);
  assert.throws(()=>verifyEmCallback(response,'0000-0000-0000-0000'),/不符/);
});

test('EM requires a unique full title if a submission number is absent',()=>{
  const paper={platform:'em',title:'Demo – One Title: Group A'};
  const entry={manuscriptId:'EM-123',title:'demo one title, group A'};
  assert.equal(findMatchingItem(paper,[entry]),entry);
  assert.equal(findMatchingItem(paper,[entry,{...entry,manuscriptId:'EM-999'}]),null);
  assert.equal(findMatchingItem(paper,[{...entry,title:'Demo – One Title: Group B'}]),null);
  assert.equal(findMatchingItem({...paper,manuscriptId:'EM-777'},[entry]),null);
  assert.equal(findMatchingItem({...paper,manuscriptId:'EM-123'},[entry]),entry);
});

function simulate(opts={}) {
  // Commands rather than elapsed wall time drive a simulated, fully offline tab pair.
  let clock=0, revealed=false, reset=false, created=false, closed=false;
  const events=[];
  const helper={url:'about:blank',id:22,windowId:1,status:'complete'};
  const parent={url:paperUrl,id:11,windowId:1,status:'complete'};
  const api={
    tabs:{
      get:async id=>id===11?parent:helper,
      create:async details=>{assert.equal(details.active,false);assert.equal(details.url,'about:blank');created=true;return helper;},
      remove:async id=>{assert.equal(id,22);closed=true;},
      update:async (id,{url})=>{
        if(id===11 && url===paperUrl){events.push('resume');parent.url=url;}
        else if(id===11){assert.match(url,/Default\.aspx\?pg=login\.asp/);reset=true;parent.url=url;}
        else {assert.equal(url,popupUrl);helper.url=opts.redirect || url;}
      },
    },
    scripting:{
      async executeScript({target,func,args,world}) {
        assert.ok(!JSON.stringify(args).includes('fake-secret'));
        if (func===getPageAuthState) return [{result:opts.orcidState || {}}];
        if (func===readEmCallback) {
          assert.equal(target.tabId,22);
          assert.equal(world,undefined);
          events.push('callback');
          return [{result:opts.response === undefined?response:opts.response}];
        }
        assert.equal(target.tabId,11);
        assert.equal(func,inspectEmLogin);
        assert.equal(world,'MAIN');
        const [site,action,ticket,reply]=args;
        assert.equal(site.code,'demo');
        if (action === 'login-existing') {
          events.push(action);
          assert.equal(reply.expectedId,expectedId);
          return [{result:{state:opts.wrongLinkedId?'mismatch':'submitted'}}];
        }
        assert.ok(ticket);
        events.push(action);
        if(action==='reveal'){revealed=true;return [{result:{state:'navigating'}}];}
        if(action==='return'){
          assert.deepEqual(reply,response);
          if(opts.navigation) throw new Error('Frame was removed');
          return [{result:{state:opts.stale?'stale':'submitted'}}];
        }
        if(opts.menu || (opts.sso && events.includes('start') && action==='inspect')) return [{result:{state:'signed-in'}}];
        if(opts.loginWall)return [{result:{state:opts.loginWall}}];
        if((opts.late && !revealed)||(opts.shell && !reset))return [{result:{state:'loading',canReveal:true}}];
        return [{result:{state:'ready',mode:opts.sso?'sso':'popup',popupUrl:opts.popupUrl||popupUrl}}];
      },
    },
  };
  const run=()=>connectEmOrcid({api,tabId:11,paperUrl,expectedId,
    ensureSession:async id=>{assert.equal(id,22);events.push('session');if(opts.sessionFails)throw new Error('challenge');},
    readResult:async id=>{assert.equal(id,11);events.push('menu');return {ok:true};},
    now:()=>clock,sleep:async ms=>{clock+=ms;},
  });
  return {run,events,stats:()=>({clock,reset,created,closed})};
}

test('slow nested login keeps its original form and returns exactly once',async()=>{
  const x=simulate({late:true});
  assert.deepEqual(await x.run(),{ok:true});
  assert.deepEqual(x.events.filter(e=>e!=='inspect'),['reveal','session','start','callback','return','menu']);
  assert.ok(x.stats().closed && !x.stats().reset);
});

test('if the initial shell stalls, use the framed login route only once',async()=>{
  const x=simulate({shell:true});
  await x.run();
  assert.ok(x.stats().reset && x.stats().closed);
  assert.equal(x.events.filter(e=>e==='session').length,1);
});

test('a valid journal session skips ORCID entirely',async()=>{
  const x=simulate({menu:true});
  await x.run();
  assert.ok(!x.stats().created);
  assert.deepEqual(x.events,['inspect','menu']);
});

test('preexisting EM linked-record screen is resolved without a password or another login flow',async()=>{
  const x=simulate({loginWall:'linked'});
  assert.deepEqual(await x.run(),{ok:true});
  assert.deepEqual(x.events,['inspect','login-existing','menu']);
  assert.equal(x.stats().created,false);
});

test('never updates from a linked-record screen showing the wrong ORCID',async()=>{
  const x=simulate({loginWall:'linked',wrongLinkedId:true});
  await assert.rejects(x.run,/不符/);
  assert.deepEqual(x.events,['inspect','login-existing']);
});

test('SSO uses the same page without a synthetic popup callback',async()=>{
  const x=simulate({sso:true});
  await x.run();
  assert.ok(!x.events.includes('return') && x.stats().closed);
});

test('EM can redirect its popup to a linked-record screen instead of returning a callback',async()=>{
  const x=simulate({redirect:base+'Default2.aspx?pg=OrcidAuthenticate.aspx'});
  await x.run();
  assert.deepEqual(x.events.filter(e=>e!=='inspect'),['session','start','resume','menu']);
  assert.equal(x.stats().closed,true);
});

test('cleanup is limited to inactive direct children still at the selected journal',async()=>{
  const open=new Map(),removed=[];
  let created;
  const api={tabs:{
    onCreated:{addListener(fn){created=fn;},removeListener(fn){assert.equal(fn,created);created=null;}},
    async get(id){return open.get(id);},
    async remove(id){removed.push(id);},
  }};
  const tracker=trackEmChildren(api,70,emSite(paperUrl));
  assert.ok(!await tracker.hasJournalWindow());
  for (const [id,extra] of [
    [1,{}],[2,{active:true}],[3,{url:base+'OtherPage.aspx'}],[4,{openerTabId:12}],[5,{pinned:true}],
    [6,{url:'https://www.editorialmanager.com/another/default2.aspx'}],[7,{}],[8,{}],
  ]) {
    const tab={id,openerTabId:70,url:paperUrl,active:false,...extra};
    open.set(id,tab);
    created(tab);
  }
  open.get(7).url='https://www.example.invalid/';
  open.delete(8);
  assert.ok(await tracker.hasJournalWindow());
  await tracker.dispose();
  assert.deepEqual(removed,[1]);
  assert.equal(created,null);
});

test('a document destroyed by the site callback is read back, never submitted twice',async()=>{
  const x=simulate({navigation:true});
  await x.run();
  assert.equal(x.events.filter(e=>e==='return').length,1);
  assert.equal(x.events.at(-1),'menu');
});

for(const [label,opts,reason] of [
 ['mismatched account',{response:{...response,orcidId:'0000-0000-0000-0000'}},/不符/],
 ['callback timeout',{response:null},/暂未返回/],
 ['wrong redirect',{redirect:'https://www.editorialmanager.com/other/OrcidPopUp.aspx'},/其他站点/],
 ['unrelated OAuth popup',{popupUrl:'https://www.example.invalid/login'},/其他站点/],
 ['fresh OAuth consent',{redirect:'https://orcid.org/oauth/authorize',orcidState:{hasAuthorizeBtn:true}},/确认新的授权/],
 ['two-factor authentication',{redirect:'https://orcid.org/signin',orcidState:{hasChallenge:true}},/本人/],
 ['sign-in error',{sessionFails:true},/challenge/],
 ['replaced form',{stale:true},/已更换/],
 ['account linking',{loginWall:'link-required'},/关联/],
 ['journal disables ORCID',{loginWall:'disabled'},/未启用/],
]) test(label + ' cannot produce a status update',async()=>{
  const x=simulate(opts);
  await assert.rejects(x.run,reason);
  const stats=x.stats();
  assert.equal(stats.created,stats.closed);
  assert.ok(!x.events.includes('menu'));
  assert.equal(x.events.filter(e=>e==='return').length,opts.stale?1:0);
});
