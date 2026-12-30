import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {emAuthorPage} from '../content/em-login.js';
import {emSite,loginEmAuthor} from '../lib/em-login.js';

const root = 'https://www.editorialmanager.com/sample/';
const paper = {platform:'em',checkUrl:root+'default2.aspx',accountId:'a'};
const account = {type:'em',id:'a'};
const fake = {username:'user@example.invalid',password:'test-only'};
function sequence(steps, {submit='submitted', redirects=false}={}) {
  const audit = [];
  let clock=0;
  const api = {
    tabs:{async get(){return {status:'complete',url: redirects && audit.includes('get') ? root+'../different/login.ashx' : paper.checkUrl};}},
    scripting:{async executeScript({func, args, target}) {
      assert.equal(func, emAuthorPage);
      assert.deepEqual(target,{tabId:23});
      const [site,action,...input] = args;
      assert.equal(site.code,'sample');
      audit.push(action);
      if(action==='submit') {
        assert.deepEqual(input,[fake.username,fake.password]);
        return submit === 'lost' ? [] : [{result:submit}];
      }
      assert.deepEqual(input,[]);
      if(action==='reveal'||action==='expand') return [{result:'opening'}];
      assert.equal(action,'inspect');
      return [{result:steps.length>1 ? steps.shift():steps[0]}];
    }},
  };
  const opts = {api,tabId:23,paper,account,attempts:new Set(),now:()=>clock,sleep:async ms=>{clock+=ms;},
    getSecret: async id=>{assert.equal(id,'a');audit.push('get');return fake;},
    readResult: async id=>{assert.equal(id,23);audit.push('read');return {status:'Under Review'};}};
  return {opts,audit};
}

test('EM waits for a delayed inline frame, opens the shell once and waits for author records',async()=>{
  const {opts,audit}=sequence(['loading','reveal','reveal','reveal','loading','ready','ready','records']);
  assert.equal((await loginEmAuthor(opts)).status,'Under Review');
  assert.deepEqual(audit.filter(x=>x!=='inspect'),['reveal','get','submit','read']);
});
test('EM reuses an active session without vault access',async()=>{
  const {opts,audit}=sequence(['loading','records']);
  await loginEmAuthor(opts);
  assert.deepEqual(audit,['inspect','inspect','read']);
});
test('EM lost delivery reply is never a reason to repeat a login',async()=>{
  const {opts,audit}=sequence(['ready','loading','ready','records'],{submit:'lost'});
  assert.equal((await loginEmAuthor(opts)).status,'Under Review');
  assert.equal(audit.filter(x=>x==='submit').length,1);
});
test('EM refuses to reuse a password after a rejected login in this batch',async()=>{
  const {opts,audit}=sequence(['ready','rejected']);
  await assert.rejects(loginEmAuthor(opts),/未接受/);
  const next=sequence(['ready','records']);
  await assert.rejects(loginEmAuthor({...next.opts,attempts:opts.attempts}),/未重复/);
  assert.equal(audit.filter(x=>x==='get').length,1);
  assert.deepEqual(next.audit,['inspect']);
});
test('EM a challenge, reset or unavailable author role never triggers the vault',async()=>{
  for(const step of ['challenge','reset','unsafe','foreign','no-author','ambiguous']){
    const {opts,audit}=sequence([step]);
    await assert.rejects(loginEmAuthor(opts));
    assert.ok(audit.every(x=>x==='inspect'));
  }
});
test('EM journal change between form detection and submit prevents any credential injection',async()=>{
  const {opts,audit}=sequence(['ready'],{redirects:true});
  await assert.rejects(loginEmAuthor(opts),/其他期刊/);
  assert.deepEqual(audit,['inspect','get']);
});
test('EM requires the same bound account, type and URL before any action',async()=>{
  const {opts,audit}=sequence(['ready','records']);
  for(const replacement of [null,{...account,id:'b'},{...account,type:'orcid'}]) {
    await assert.rejects(loginEmAuthor({...opts,account:replacement}),/绑定/);
  }
  assert.deepEqual(audit,[]);
});

function fixture({action='submit',menu=false,formUrl=root+'login.ashx',journal='sample',method='post',
  submitUrl,otherFrame=false,hasAuthor=true,showCode=false,dupe=false,hidden=false}={}) {
  const clicked=[],edits=[];
  class Input {
    set value(value){this.v=value;edits.push(this.type);}
    get value(){return this.v;}
    focus(){} blur(){} dispatchEvent(){}
  }
  function frame(url) {
    return {readyState:'complete', location:new URL(url),forms:[],body:{innerText:''},
      defaultView:{HTMLInputElement:Input,Event,getComputedStyle:()=>({visibility:'visible'})},
      querySelector:()=>null,querySelectorAll:()=>[]};
  }
  const top=frame(paper.checkUrl);
  const embedded=frame(otherFrame?root+'../other/login.ashx':root+'login.ashx');
  const element=(doc,extra={})=>({ownerDocument:doc,getClientRects:()=>[1],...extra});
  const nav=element(top,{href:root+'login.ashx',target:'content',click:()=>clicked.push('login')});
  top.querySelector=sel=>sel.startsWith('a#Login')?nav:null;
  top.querySelectorAll=sel=>sel.includes('iframe, frame')?[element(top,{contentDocument:embedded})]:[];
  if(!menu) {
    if(showCode)embedded.body.innerText='Enter your verification code';
    const f={name:'loginForm',action:formUrl,method,target:'',querySelector:s=>s.startsWith('select')?{value:journal}:null};
    const user=Object.assign(new Input(),element(embedded,{form:f,type:'text'}));
    const pass=Object.assign(new Input(),element(embedded,{form:f,type:'password'}));
    const role=element(embedded,{form:f,formAction:submitUrl,hasAttribute:a=>a==='formaction'&&!!submitUrl,
      isConnected:true,click:()=>clicked.push('author'),getClientRects:()=>hidden?[]:[1]});
    const reviewer=element(embedded,{form:f,click:()=>clicked.push('reviewer')});
    f.querySelectorAll=s=>s.includes('authorLogin')?hasAuthor?(dupe?[role,role]:[role]):[]:
      s.includes('username')?[user]:s.includes('type="password"')?[pass]:[reviewer];
    embedded.forms=[f];
  }
  const state=runInNewContext('('+emAuthorPage.toString()+')(site,action,name,secret)',{
    document:top,location:top.location,site:emSite(paper.checkUrl),URL,action,name:fake.username,secret:fake.password,
  });
  return {state,clicked,edits};
}
test('a shell opens its targeted login link without typing in the top document',()=>{
  assert.equal(fixture({menu:true,action:'inspect'}).state,'reveal');
  assert.deepEqual(fixture({menu:true,action:'reveal'}),{state:'opening',clicked:['login'],edits:[]});
});
test('only an author role in the correct nested frame receives the two test values',()=>{
  assert.deepEqual(fixture({action:'inspect'}),{state:'ready',clicked:[],edits:[]});
  assert.deepEqual(fixture(),{state:'submitted',clicked:['author'],edits:['text','password']});
});
test('unsafe, hidden and non-author form variants never get a value or click',()=>{
  for(const settings of [{formUrl:'https://example.invalid/'},{formUrl:root+'../other/login.ashx'},{method:'get'},
    {submitUrl:'https://example.invalid/'},{journal:'other'},{otherFrame:true},{showCode:true},{hidden:true},{hasAuthor:false},{dupe:true}]) {
    const result=fixture(settings);
    assert.deepEqual(result.clicked,[]);
    assert.deepEqual(result.edits,[]);
  }
});

test('a delayed password disclosure following the shell link opens only once',async()=>{
  const {opts,audit}=sequence(['loading','reveal','reveal','expand','expand','ready','records']);
  assert.equal((await loginEmAuthor(opts)).status,'Under Review');
  assert.deepEqual(audit.filter(x=>x!=='inspect'),['reveal','expand','get','submit','read']);
});
