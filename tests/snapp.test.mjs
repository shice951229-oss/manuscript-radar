import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readFile} from 'node:fs/promises';
import {snappPage} from '../content/snapp.js';
import {getPageAuthState} from '../content/autofill.js';
import {checkSnapp, snappMatch, snappPortal} from '../lib/snapp.js';
import {parseSnappDetail} from '../lib/parsers.js';

const id='ffffffff-0000-0000-0000-000000000000';
const other='aaaaaaaa-1111-1111-1111-111111111111';
const detail='https://submission.springernature.com/submission-details/'+id;
const dashboard='https://link.springernature.com/home/submissions';
const gateway='https://idp-personal-authenticator.springernature.com/gateway';
const authorize='https://orcid.org/oauth/authorize';
const account={id:'acc-1',type:'orcid',orcidId:'0000-0000-0000-000X'};
const study={platform:'snapp',checkUrl:detail,manuscriptId:id,title:'Unique test manuscript title',accountId:account.id};
const record={manuscriptId:id,title:study.title,status:'Peer review'};
const otherOrcid='1111-1111-1111-1111';

function scenario(frames, parsed={items:[record]}) {
  const audit=[];
  let tick=0, current;
  const api={
    tabs:{
      async get(){
        current=frames.length===1?frames[0]:frames.shift();
        const url=current?.url || (current.orcid ? authorize : current.phase==='login' ? gateway : detail);
        return {url,status:current.loading?'loading':'complete'};
      },
      async update(_,options){assert.equal(options.url,detail);audit.push('visit');}
    },
    scripting:{async executeScript({target,func,args}){
      assert.deepEqual(target,{tabId:42});
      if(func===getPageAuthState){
        if(args[0]==='continue'){
          assert.deepEqual(args,['continue',account.orcidId]);
          audit.push('continue');
          return [{result:{clicked:true}}];
        }
        assert.deepEqual(args,[]);
        return [{result:current.orcid}];
      }
      assert.equal(func,snappPage);
      if(args[0]==='login'){audit.push('click');return [{result:'clicked'}];}
      assert.deepEqual(args,['inspect']);
      return [{result:current.phase}];
    }},
  };
  return {audit,opts:{api,paper:study,tabId:42,account,attempts:new Set(),now:()=>tick,sleep:async ms=>{tick+=ms;},
    readPortal:async()=>{audit.push('read');return {snap:{url:detail},parsed};},
    ensureSession:async()=>{audit.push('prepare');return account.orcidId;}}};
}
const login={phase:'login'},portal={phase:'portal'},chooser={orcid:{chooser:true,detectedOrcidId:account.orcidId}};
test('an active submission-details session never switches ORCID or opens its login',async()=>{
  const {audit,opts}=scenario([{loading:true},portal]);
  assert.deepEqual(await checkSnapp(opts),record);
  assert.deepEqual(audit,['visit','read']);
});
test('the publisher being unavailable never clears another site session or triggers login',async()=>{
  for(const [phase,why] of [['unavailable',/Application Unavailable/],['not-found',/未找到/],['challenge',/验证/],['consent',/授权/]]){
    const {audit,opts}=scenario([{phase}]);
    await assert.rejects(checkSnapp(opts),why);
    assert.deepEqual(audit,['visit']);
  }
});
test('a delayed ORCID chooser continues only for the bound ID and only once',async()=>{
  const {audit,opts}=scenario([login,login,login,chooser,chooser,{loading:true},portal]);
  assert.deepEqual(await checkSnapp(opts),record);
  assert.deepEqual(audit,['visit','prepare','visit','click','continue','read']);
});
test('ORCID consent, account mismatch and step-up prompts never result in consent or a write',async()=>{
  for(const [orcid,error] of [[{hasAuthorizeBtn:true},/授权/],[{hasChallenge:true},/验证/],
    [{hasOrcidInvalid:true},/登录未通过/],[{chooser:true,detectedOrcidId:otherOrcid},/身份/],[{chooser:true},/身份/]]){
    const {audit,opts}=scenario([login,login,{orcid},portal]);
    await assert.rejects(checkSnapp(opts),error);
    assert.deepEqual(audit,['visit','prepare','visit','click']);
  }
});
test('automatic checks cannot sign in, and a failed manual login is not repeated for the next paper',async()=>{
  const {audit,opts}=scenario([login]);
  await assert.rejects(checkSnapp({...opts,allowLogin:false}),/定时巡检/);
  await assert.rejects(checkSnapp({...opts,account:{...account,id:'other'}}),/绑定/);
  assert.equal(audit.includes('prepare'),false);
  await assert.rejects(checkSnapp(opts),/重复提交/);
  await assert.rejects(checkSnapp(opts),/本轮/);
  assert.equal(audit.filter(x=>x==='prepare').length,1);
  const next=scenario([portal]);
  assert.deepEqual(await checkSnapp({...next.opts,attempts:opts.attempts}),record);
  assert.equal(next.audit.includes('prepare'),false);
});
test('foreign redirect, wrong detail ID, duplicates and a coarse account page are not status evidence',async()=>{
  for(const raw of ['http://submission.springernature.com/','https://idp.springernature.com/',
      'https://submission.springernature.com.invalid/','https://login@link.springernature.com/'])assert.equal(snappPortal(raw),false);
  const h=scenario([{url:'https://www.editorialmanager.com/demo/?submission.springernature.com',phase:'login'}]);
  await assert.rejects(checkSnapp(h.opts),/跳转/);
  assert.deepEqual(h.audit,['visit']);
  assert.throws(()=>snappMatch(study,{url:detail.replace(id,other)},{items:[record]}),/其他稿件/);
  assert.equal(snappMatch(study,{url:detail},{items:[record,record]}),null);
  assert.equal(snappMatch(study,{url:dashboard},{items:[record]}),null);
  assert.equal(snappMatch(study,{url:detail},{items:[{...record,status:''}]}),null);
  assert.equal(snappMatch({...study,checkUrl:dashboard},{url:dashboard},{items:[{...record,title:'Unique test manuscript title, other'}]}),null);
});
test('a stored mismatched manuscript URL is stopped before navigation',async()=>{
  const h=scenario([portal]);
  await assert.rejects(checkSnapp({...h.opts,paper:{...study,manuscriptId:other}}),/其他稿件/);
  assert.deepEqual(h.audit,[]);
});

function chooserDom({idText=account.orcidId,alternate='',hidden=false,action='inspect',expected=account.orcidId,
  consent=false,challenge=false,visibleId=true}={}) {
  let clicks=0;
  const visible={getClientRects:()=>[{}]};
  const proceed={...visible,innerText:'Continue as Example',click:()=>clicks++};
  const link=id=>({...visible,tagName:'A',href:'https://orcid.org/'+id,textContent:id});
  const links=[link(idText)];
  if(alternate)links.push(link(alternate));
  if(hidden)links[0].getClientRects=()=>[];
  const document={body:{innerText:'You are currently signed in as Example '+idText},
    querySelectorAll:q=>q==='button'?[proceed]:visibleId?links:[],
    querySelector:q=>consent&&q.includes('authorize-button')||challenge&&q.includes('one-time-code')?visible:null,
    contains:()=>true};
  const state=runInNewContext('('+getPageAuthState.toString()+')(action,expected)',{
    action,expected,document,location:new URL('https://orcid.org/signin'),URL,getComputedStyle:()=>({visibility:'visible'}),
  });
  return {state,clicks};
}
test('the ORCID continue-as page without any username or password is a signed-in account chooser',()=>{
  const {state,clicks}=chooserDom();
  assert.equal(state.chooser,true);
  assert.equal(state.hasOrcidForm,false);
  assert.equal(state.isSignedIn,true);
  assert.equal(state.detectedOrcidId,account.orcidId);
  assert.equal(clicks,0);
  assert.equal(chooserDom({action:'continue'}).clicks,1);
});
test('ambiguous, hidden, unverified or wrong ORCID identities cannot be continued',()=>{
  for(const opts of [{alternate:otherOrcid},{expected:''},{hidden:true},{visibleId:false},{challenge:true},{consent:true},{idText:otherOrcid}]){
    const {state,clicks}=chooserDom({...opts,action:'continue'});
    assert.equal(state.clicked,false);assert.equal(clicks,0);
  }
});
function snPage({host=gateway,text='Log in, or register',url='https://idp-google-authenticator.nature.com/orcid/pre-auth',action='inspect',duplicate=false}={}){
  let clicks=0;
  const anchor={getClientRects:()=>[{}],innerText:'Continue with ORCID',href:url,target:'',click:()=>clicks++};
  const state=runInNewContext('('+snappPage.toString()+')(action)',{
    action,URL,location:new URL(host),getComputedStyle:()=>({visibility:'visible'}),
    document:{body:{innerText:text},title:'',querySelector:()=>null,querySelectorAll:q=>q==='a[href]'?(duplicate?[anchor,anchor]:[anchor]):[]},
  });
  return {state,clicks};
}
test('only one official ORCID button is activated on a verified Springer Nature page',()=>{
  assert.equal(snPage().state,'login');
  assert.equal(snPage({action:'login'}).clicks,1);
  for(const opts of [{host:'https://else.invalid'},{url:'https://orcid.org/other'},{url:'https://evil.invalid/orcid/pre-auth'},
    {url:'https://idp-google-authenticator.nature.com/other'},{duplicate:true},{text:'Enter your verification code'}]){
    assert.equal(snPage({...opts,action:'login'}).clicks,0);
  }
});
test('a Springer Nature application error is distinct from a manuscript not found',()=>{
  const result=snPage({text:'HTTP 404 Application Unavailable This Springer Nature application is currently unavailable.'});
  assert.equal(result.state,'unavailable');assert.equal(result.clicks,0);
  assert.equal(snPage({text:'404 Not Found'}).state,'not-found');
});
test('both extension builds omit cookie access and do not grant new OAuth permissions',async()=>{
  const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
  const manifest=JSON.parse(await read('manifest.json'));
  assert.equal(manifest.permissions.includes('cookies'),false);
  const implementation=await Promise.all(['background.js','content/autofill.js','lib/snapp.js'].map(read));
  assert.doesNotMatch(implementation.join('\n'),/cookies\.(remove|getAll)|clickOrcidAuthorizeButton/);
});

function detailDoc(body) {
  return {body:{innerText:body},querySelector:()=>({textContent:study.title})};
}
test('review invitation, acceptance and report figures come only from the current section',()=>{
  for (const example of [
    'Your submission is in peer review. The editor invited more than 10 reviewer(s). 2 reviewer(s) that have accepted. We received 1 reviewer report(s).',
    'Your submission is in peer review. We invited more than 10 reviewers. 2 reviewers have accepted. The editor received 1 reviewer report.',
    '正在同行评审中。邀请了超过 10 位审稿人，已有 2 位审稿人接受，已收到 1 份审稿人报告。',
  ]){
    const txt='Current Status Last update: 11 May 2026 '+example+' Submission history We received 9 reviewer reports.';
    const row=parseSnappDetail(detailDoc(txt),detail).items[0];
    assert.equal(row.manuscriptId,id);
    assert.equal(row.status,'Peer review — invited more than 10 reviewer(s); 2 accepted to review; 1 report(s) received');
    assert.equal(new Date(row.updatedAt).getFullYear(),2026);
  }
});
test('unknown labels, failures and history cannot replace the last reported status',()=>{
  for(const body of ['HTTP 404 Application Unavailable','404 Not Found','Current status Please wait while the page loads',
      'Enter your verification code. Current status Accepted','Submission history Your submission is in peer review']) {
    assert.equal(parseSnappDetail(detailDoc(body),detail).items.length,0);
  }
  const changed = parseSnappDetail(detailDoc('CURRENT STATUS Decision in progress. Submission history Your submission is in peer review.'),detail);
  assert.equal(changed.items[0].status,'Decision in progress');
  assert.equal(snappMatch({...study,status:'Peer review — invited 3 reviewer(s)'},{url:detail},{items:[record]}),null);
});
