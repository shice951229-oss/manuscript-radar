import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { wileyPage, wileyRecords } from '../content/wiley.js';
import { checkWiley, wileyOrigin, wileyStep } from '../lib/wiley.js';
import { parseWileyDashboard } from '../lib/parsers.js';

const home = 'https://authors.wiley.com/dashboard';
const login = 'https://wiley.scienceconnect.io/login';
const paper = { platform:'wiley', journal:'Sample Journal', title:'Our synthetic paper', manuscriptId:'T-123', accountId:'test', checkUrl:home };
const identity = { username:'example@example.invalid', password:'synthetic' };
const match = { manuscriptId:'T-123', status:'Under Review' };

function simulation(phases, rows=[match]) {
  const events=[], submitted=[], calls=[];
  let tick=0, reads=0;
  const api={
    tabs:{get:async()=>({url:phases[0]==='records'?home:login,status:'complete'})},
    scripting:{async executeScript({target,func,args}) {
      assert.deepEqual(target,{tabId:8});
      if (func===wileyRecords) {
        assert.deepEqual(args,[paper.manuscriptId,'']);
        events.push('list');
        return [{result:rows}];
      }
      assert.equal(func,wileyPage);
      calls.push([...args]);
      if(args[0]==='inspect'){
        assert.deepEqual(args,['inspect']);
        const state=phases.length>1?phases.shift():phases[0];
        events.push(state);
        return [{result:state}];
      }
      submitted.push(args[0]);
      if(args[0]==='email') assert.deepEqual(args,['email',identity.username]);
      return [{result:'submitted'}];
    }},
  };
  const options={api,tabId:8,paper,account:{type:'wiley',id:'test'},clock:()=>tick,sleep:async ms=>{tick+=ms;},
    getSecret:async id=>{reads++;assert.equal(id,paper.accountId);return identity;}};
  return {options,events,submitted,calls,reads:()=>reads};
}

test('only the two official HTTPS origins are considered',async()=>{
  assert.equal(wileyOrigin(home),'https://authors.wiley.com');
  assert.equal(wileyOrigin(login),'https://wiley.scienceconnect.io');
  for (const url of ['https://authors.wiley.com.example.invalid',login.replace('https:','http:'),
    'https://bad@authors.wiley.com','https://authors.wiley.com:8080/', 'https://orcid.org/', 'invalid']) {
    assert.equal(wileyOrigin(url),null);
  }
  const h=simulation(['email']);
  h.options.api.tabs.get=async()=>({url:home});
  assert.equal(await wileyStep(h.options.api,8,'password',identity),'outside');
  assert.equal(h.calls.length,0);
});

test('an active author session needs no vault access or form submission',async()=>{
  const h=simulation(['loading','loading','records']);
  assert.deepEqual(await checkWiley(h.options),match);
  assert.deepEqual(h.events,['loading','loading','records','list']);
  assert.equal(h.reads(),0);
  assert.deepEqual(h.submitted,[]);
});

test('a delayed two-step sign-in submits each step once, including during repeated renders',async()=>{
  const h=simulation(['loading','email','email','loading','password','password','loading','records']);
  assert.deepEqual(await checkWiley(h.options),match);
  assert.deepEqual(h.submitted,['email','password']);
  assert.equal(h.reads(),1);
  assert.equal(h.calls.filter(values=>values.includes(identity.password)).length,1);
  assert.deepEqual(h.calls.find(values=>values[0]==='password'),['password',identity.username,identity.password,true]);
});

test('a code request, registration or rejected login stops the flow',async()=>{
  for(const [phase,error] of [['challenge',/安全验证/],['enrollment',/创建或更新密码/],['rejected',/未接受/],['mismatch',/无法核对/]]){
    const h=simulation(['email',phase,'records']);
    await assert.rejects(checkWiley(h.options),error);
    assert.deepEqual(h.submitted,['email']);
    assert.ok(!h.calls.some(args=>args.includes(identity.password)));
    assert.ok(!h.events.includes('list'));
  }
});

test('scheduled checks cannot initiate a sign-in and an account is not prompted twice per batch',async()=>{
  const h=simulation(['email']);
  await assert.rejects(checkWiley({...h.options,allowLogin:false}),/定时巡检/);
  assert.equal(h.reads(),0);
  assert.deepEqual(h.submitted,[]);
  const attempts=new Set();
  const first=simulation(['email','challenge']);
  await assert.rejects(checkWiley({...first.options,attempts}),/安全验证/);
  await assert.rejects(checkWiley({...h.options,attempts}),/未重复提交/);
  assert.equal(h.reads(),0);
  const signedIn=simulation(['records']);
  assert.deepEqual(await checkWiley({...signedIn.options,allowLogin:false,attempts}),match);
});

test('a missing or different account, redirected page or disabled form cannot receive credentials',async()=>{
  for(const account of [null, {type:'orcid',id:'test'}, {type:'wiley',id:'other'}]){
    const h=simulation(['password']);
    await assert.rejects(checkWiley({...h.options,account}),/绑定 Wiley/);
    assert.equal(h.reads(),0);
  }
  for (const state of ['outside','blocked','ambiguous','unsafe-form','unknown-form']) {
    const h=simulation([state]);
    await assert.rejects(checkWiley(h.options),/Wiley/);
    assert.equal(h.reads(),0);
  }
  const wait=simulation(['loading']);
  await assert.rejects(checkWiley(wait.options),/加载或跳转/);
  assert.ok(wait.events.length>1);
});

test('unknown, conflicting and duplicate statuses never replace a tracked status',async()=>{
  for (const rows of [[],[match,match],[{...match,manuscriptId:'T-124'}],[{...match,status:''}]]){
    const h=simulation(['records'],rows);
    await assert.rejects(checkWiley(h.options),/保留原状态/);
    assert.equal(h.reads(),0);
  }
});

const sample='My dashboard\nOther synthetic article\nAccepted\nManuscript ID: T-122\nPublication: Test journal\nOur synthetic paper\nUnder Review\nManuscript ID: T-123\nPublication: Example\nSubmitted 19 May 2026';
function liveRows(text,id='T-123',title='',url=home) {
  const window={};window.top=window;
  const value=runInNewContext('('+wileyRecords.toString()+')(id,title)',{window,document:{body:{innerText:text}},location:new URL(url),id,title});
  return JSON.parse(JSON.stringify(value));
}
test('read only the uniquely targeted live row and omit other dashboard content',()=>{
  assert.deepEqual(liveRows(sample),[match]);
  assert.deepEqual(liveRows(sample,'T-12'),[]);
  assert.deepEqual(liveRows(sample,'T-1234'),[]);
  assert.deepEqual(liveRows(sample+sample),[]);
  assert.deepEqual(liveRows(sample,'T-123','',login),[]);
  assert.deepEqual(liveRows(sample,'','Our synthetic paper'),[{...match,title:paper.title}]);
  assert.deepEqual(liveRows(sample,'','synthetic paper'),[]);
  assert.deepEqual(liveRows(sample.replace('Under Review','unidentified')),[]);
  assert.deepEqual(liveRows(sample.replace('Manuscript ID: T-123','稿件编号：T-123')),[match]);
});

test('separate a loading shell from a confirmed login or code prompt',()=>{
  function parse(text, field='') {
    return parseWileyDashboard({body:{innerText:text},querySelector:sel=>!!field&&sel.includes(field)},home);
  }
  assert.ok(parse('My dashboard').emptyShell && !parse('My dashboard').needLogin);
  assert.ok(parse('Sign in to continue','email').needLogin);
  assert.ok(parse('请输入验证码','one-time-code').challenge);
  const read=parse(sample);
  assert.equal(read.items.length,2);
  assert.equal(read.items[1].title,paper.title);
  assert.equal(read.items[1].journal,'Example');
  assert.ok(read.items[1].submittedAt);
});

test('both Wiley components are packaged for every target',async()=>{
  const build=await readFile(new URL('../tools/build.mjs',import.meta.url),'utf8');
  assert.match(build,/content\/wiley\.js/);
  assert.match(build,/lib\/wiley\.js/);
});

// Invoke the serialized function, as the web extension does, without a real
// portal or access to browser credentials. Only the documented form fields
// and button can be changed in this fixture.
function formFixture(opts={}) {
  const url=new URL(opts.location || login);
  const window={};window.top=window;
  const visible={getClientRects:()=>[{}]};
  const box={...visible,innerText:opts.heading||'登录 CONNECT'};
  const form={
    innerText:opts.label||'', action:opts.action||url.href,
    getAttribute:key=>key==='method'?opts.method||null:null,
    querySelectorAll:()=>[button],
  };
  const log=[];
  class Input {
    constructor(key) { this.key=key;this.form=form;this.text=''; }
    getClientRects(){return [{}];}
    get value(){return this.text;}
    set value(v){this.text=v;log.push(this.key);}
    focus(){}
    dispatchEvent(){}
  }
  const user=new Input('email');
  user.text=opts.existing||'';
  const pass=new Input('password');
  const button={...visible,innerText:opts.button||'继续',form,isConnected:true,
    getAttribute:key=>key==='formaction'?opts.override||null:null,click(){log.push('click');}};
  const document={baseURI:url.href,body:{innerText:opts.label||'登录 CONNECT'},querySelectorAll:s=>{
    if (s==='h1,h2') return [box];
    if (s==='input[autocomplete="new-password"]') return opts.enroll?[pass]:[];
    if (s.includes('one-time-code')) return opts.code?[box]:[];
    if (s.includes('email-input')) return opts.user===false?[]:[user];
    if (s.includes('current-password')) return opts.pass?[pass]:[];
    return [];
  }};
  const run=(...args)=>runInNewContext('('+wileyPage.toString()+')(...args)',{
    args,window,document,location:url,URL,HTMLInputElement:Input,Event:class{},getComputedStyle:()=>({visibility:'visible'}),
  });
  return {log,run};
}

test('the email-only CONNECT form works and can never consume a password',()=>{
  const page=formFixture();
  assert.equal(page.run(),'email');
  assert.equal(page.run('password',identity.username,identity.password),'email');
  assert.deepEqual(page.log,[]);
  assert.equal(page.run('email',identity.username),'submitted');
  assert.deepEqual(page.log,['email','click']);
});

test('a confirmed password step only accepts a consistent identity',()=>{
  const ok=formFixture({user:false,pass:true,button:'Sign in',label:identity.username});
  assert.equal(ok.run(),'password');
  assert.equal(ok.run('password',identity.username,identity.password,true),'submitted');
  assert.deepEqual(ok.log,['password','click']);
  for(const options of [
    {user:false,pass:true,label:'other@example.invalid'},
    {user:true,pass:true,existing:'other@example.invalid'},
    {user:false,pass:true},
  ]){
    const page=formFixture(options);
    assert.equal(page.run('password',identity.username,identity.password,false),'mismatch');
    assert.deepEqual(page.log,[]);
  }
});

test('a 6-digit verification form and the subsequent create-password page are never auto-filled',()=>{
  for(const [options,expected] of [
    [{user:false,code:true},'challenge'],
    [{pass:true,label:'请在下方输入验证码以继续'},'challenge'],
    [{pass:true,enroll:true},'enrollment'],
    [{pass:true,location:login+'/update/password'},'enrollment'],
    [{pass:true,heading:'创建密码'},'enrollment'],
    [{pass:true,heading:'Reset your password'},'enrollment'],
    [{pass:true,label:'密码错误'},'rejected'],
    [{pass:true,action:'https://example.invalid/'},'unsafe-form'],
    [{pass:true,override:'//other.example.invalid/login'},'unsafe-form'],
    [{pass:true,method:'get'},'unsafe-form'],
    [{pass:true,button:'Register'},'unknown-form'],
    [{pass:true,location:'https://example.invalid/login'},'outside'],
  ]) {
    const page=formFixture(options);
    assert.equal(page.run('password',identity.username,identity.password,true),expected);
    assert.deepEqual(page.log,[]);
  }
});
