// Executed only in an ephemeral WKWebExtension test context. No access to user profiles.
async function verifyExtension() {
  const result = { checks:[], widths:[] };
  const $ = s=>document.querySelector(s);
  function test(condition, description){
    if (!condition) throw new Error(description);
    result.checks.push(description);
  }
  async function waitFor(fn,description){
    for (let n=0; n<200 && !fn() && !window.errors?.length;n++) await new Promise(resolve=>setTimeout(resolve,15));
    test(fn(),description);
  }
  function size(label){
    const width=document.documentElement.scrollWidth;
    const modal=$('#modalBox');
    const delta=modal?.clientWidth ? modal.scrollWidth - modal.clientWidth:0;
    if (width>innerWidth || delta>1) result.widths.push({label,width,innerWidth,modalOverflow:delta});
  }
  const api = globalThis.browser ?? globalThis.chrome;
  const message = async(type, data={}) => {
    const response=await api.runtime.sendMessage({type,...data});
    if (!response?.ok) throw new Error(type+': '+response?.error);
    return response;
  };
  const state = async()=> (await message('get-state')).state;
  try {
   await waitFor(()=>$('#releaseBanner')?.textContent.includes('v99.0.1'),'cached release in extension UI');
   test($('#releaseBanner .btn-primary').href==='https://github.com/shice951229-oss/manuscript-radar/releases/download/v99.0.1/Manuscript-Radar-Safari-v99.0.1.zip','Safari package selected');
   test($('#releaseBanner a').rel.includes('noreferrer') && $('#releaseBanner a').href.endsWith('/releases/tag/v99.0.1'),'release details');
   size('new version notice');
   if ($('#btnOpen')) {
     await waitFor(()=>document.querySelectorAll('.pop-stat').length===4,'popup stats');
     test($('#btnCheck').disabled && !!$('.pop-empty'), 'popup starts with no active checks');
     test((await message('check-parser')).mode === 'document','popup messaging');
     size('popup');
     // The empty state doesn't exercise intrinsic sizing, long words or
     // pinned badges. Render the real popup again in an isolated frame.
     const journals = ['European Radiology', 'Neuropsychobiology', 'BMC Musculoskeletal Disorders',
       'VeryLongUnbrokenJournalName'.repeat(4), 'Sample journal'];
     const papers = journals.map((journal,i) => ({
       id:'demo-p'+(i+1), journal, title:'A long sample title '.repeat(6),
       status:i===4?'Editor Invited':'Awaiting HE Assignment', stage:'editor',
       ownerLabel:i===3?'A research group with a long name':i===2?'':'Demo',
       updatedAt:Date.now()-86400000*(i===4?60:i), unseen:i===3,
     }));
     await api.storage.local.set({mr_papers:papers});
     const frame=document.createElement('iframe');
     frame.style.cssText='position:fixed;top:0;left:0;border:0;width:390px;height:540px;';
     frame.src=api.runtime.getURL('ui/popup.html');
     document.body.append(frame);
     await waitFor(()=>frame.contentDocument?.querySelectorAll('.pop-item').length===papers.length,'populated popup');
     const doc=frame.contentDocument;
     const items=[...doc.querySelectorAll('.pop-item')];
     test(items[0].matches('button.pinned') && items[0].querySelector('.badge-new'),'pinned record stays first and keyboard accessible');
     test(items[0].querySelector('.pop-journal').title===journals[3] &&
       items[0].querySelector('.pop-title').title===papers[3].title,'unabridged hover labels');
     test(items.some(el=>el.querySelector('.pop-stage').textContent==='停滞预警'),'stall is visible');
     for (const width of [224,320,390,480]) {
       frame.style.width=width+'px';
       frame.getBoundingClientRect();
       const rect=el=>el.getBoundingClientRect();
       test(doc.documentElement.scrollWidth<=width && doc.body.offsetWidth===Math.min(390,width),'popup width '+width);
       const heights=items.map(el=>rect(el).height);
       test(Math.max(...heights)-Math.min(...heights)<=1 && Math.max(...heights)<85,'uniform three-row cards '+width);
       test(items.every(el=>['.pop-stage','.pop-date'].every(sel=>{
         const part=el.querySelector(sel);
         return part.scrollWidth<=part.clientWidth+1 && rect(part).right<rect(el).right &&
           rect(part).left>rect(el).left && rect(part).height<25;
       })),'badges and dates contained '+width);
       test(rect(doc.querySelector('#btnOpen')).right<=width && rect(doc.querySelector('#btnCheck')).left>=0,'footer fits '+width);
     }
     frame.remove();
     result.errors=window.errors;
     return JSON.stringify(result);
   }
   await waitFor(()=>document.querySelectorAll('.journal-item').length===104,'journal library');
   const original=await state();
   test(original.papers.length===0 && original.accounts.length===0 && original.settings.intervalMinutes===0,'fresh installation');
   test($('#btnCheckAll').disabled && $('#welcome').hidden===false, 'first-use controls');
   size('home');
   await waitFor(()=>$('#startupCheck')?.dataset.state==='ready' && document.title.includes('本机自检通过'),'first launch local check');
   $('[data-tab="settings"]').click();
   test($('#releaseInstalled').textContent==='v'+api.runtime.getManifest().version && $('#releaseAuto').checked && !$('#releasePackage').hidden,'release settings');
   size('version settings');
   $('#releaseBanner button').click();
   await waitFor(()=>$('#releaseBanner').hidden && $('#releaseStatus').textContent.includes('暂缓提醒'),'snoozed notice');
   test(!$('#releasePackage').hidden && (await message('release',{action:'status'})).update.paused,'manual download while snoozed');
   $('#releaseAuto').click();
   await waitFor(()=>!$('#releaseAuto').disabled && !$('#releaseAuto').checked,'disable update checks');
   test(!(await message('release',{action:'status'})).update.enabled && (await state()).settings.intervalMinutes===0,'independent settings');
   $('[data-tab="papers"]').click();
   $('#btnTest').click();
   await waitFor(()=>$('#compatResult').textContent.includes('已正确识别'),'WebKit background parser');
   const emptyCheck=await message('run-check');
   test(emptyCheck.result.ok===0 && !(await state()).meta.lastFullCheckAt,'no fetch for empty list');
   $('[data-go="journals"]').click();
   size('library');
   $('#journalSearch').value='BMC Medicine';
   $('#journalSearch').dispatchEvent(new Event('input'));
   test(document.querySelectorAll('.journal-item').length===1,'journal search');
   $('[data-quick-add]').click();
   size('quick add');
   test($('#npJournal').value==='BMC Medicine' && $('#npUrl').value.startsWith('https://') && !$('#npAcc').value, 'prefill without binding');
   $('#npTitle').value='Local verification manuscript in a temporary test container';
   $('#npMsId').value='TEST-MR-012';
   $('#npStatus').value='Under Review';
   $('#btnConfirmAddPaper').click();
   await waitFor(()=>$('.paper-card') && $('#welcome').hidden,'add manuscript');
   $('[data-tab="papers"]').click();
   test((await state()).papers[0].stage==='review' && !$('#btnCheckAll').disabled && !document.title.includes('本机自检通过'), 'saved state');
   size('paper list');
   $('[data-act="edit"]').click();
   size('edit');
   $('#edStatus').value='Major Revision';
   $('#btnSaveEdit').click();
   await waitFor(()=>$('.paper-card')?.innerText.includes('Major Revision'),'edit status');
   const p=(await state()).papers[0];
   test(p.stage==='revision' && p.history.length===2,'history');
   $('[data-act="timeline"]').click();
   test($('.timeline').innerText.includes('Under Review'),'timeline');
   $('[data-act="transfer"]').click();
   size('transfer');
   $('#trJournal').value='Test Journal (local)';
   $('#btnConfirmTransfer').click();
   await waitFor(()=>$('.paper-journal').textContent==='Test Journal (local)','transfer');
   const moved=(await state()).papers[0];
   test(moved.transferChain.length===1 && !moved.checkUrl && !moved.accountId,'transfer isolated');
   $('[data-tab="chains"]').click();
   size('chain');
   $('[data-tab="accounts"]').click();
   $('#newAccLabel').value='Offline test';
   $('#newAccType').value='em';
   $('#btnAddAccount').click();
   await waitFor(()=>!!$('.acc-card'),'account configuration');
   size('account');
   const account=(await state()).accounts[0], salt=crypto.randomUUID(), pass=crypto.randomUUID();
   $('[data-u]').value='local@example.invalid';
   $('[data-p]').value=salt;
   $('[data-save-acc]').click();
   await waitFor(()=>!!$('[data-clear-sec]'),'encrypted account storage');
   const vault=await import(api.runtime.getURL('lib/vault.js'));
   const store=await import(api.runtime.getURL('lib/store.js'));
   const saved=await vault.getAccountSecret(account.id);
   test(saved?.password===salt && !JSON.stringify(await api.storage.local.get(null)).includes(salt),'encrypted local storage round trip');
   const backup=await store.exportFullBackup(pass);
   test(!backup.includes('v99.0.1') && !backup.includes('mr_release_status_v1'),'update cache excluded from backup');
   test(!backup.includes(salt) && !!JSON.parse(backup).secrets.ct,'backup password protection');
   let noPass=false;
   try {await store.importFullBackup(backup,'')} catch{noPass=true}
   test(noPass && (await state()).papers.length===1,'missing passphrase refused');
   let refused=false;
   try {await store.importFullBackup(backup,'other-passphrase')} catch{refused=true}
   test(refused && (await vault.getAccountSecret(account.id))?.password===salt,'wrong passphrase refused');
   await vault.deleteAccountSecret(account.id);
   test((await vault.getAccountSecret(account.id))===null,'synthetic secret removal');
   const imported=await store.importFullBackup(backup, pass);
   test(imported.secrets===1 && (await vault.getAccountSecret(account.id))?.password===salt,'backup restore');
   const retryA=await store.addPaper({journal:'Synthetic Test Journal A',title:'Test data only',platform:'em',status:'Under Review',checkUrl:'https://www.editorialmanager.com/demo/default2.aspx'});
   const retryB=await store.addPaper({journal:'Synthetic Test Journal B',title:'A second sample',platform:'em',status:'With Editor',checkUrl:'https://www.editorialmanager.com/demo2/default2.aspx'});
   await store.recordPaperError(retryA.id,'ORCID 已验证，但未能提交 Editorial Manager 登录表单');
   await store.recordPaperError(retryB.id,'未在 Editorial Manager 登录页找到 ORCID 登录入口');
   $('[data-tab="settings"]').click();
   size('settings');
   $('#setStallEditor').value='35';
   $('#btnSaveSettings').click();
   await waitFor(()=>$('#toast').textContent.includes('已保存并生效'),'save settings');
   test((await state()).settings.stallEditorDays===35,'settings persisted');
   $('[data-tab="papers"]').click();
   await waitFor(()=>!$('#btnRetry').hidden,'retry available');
   $('#filterFailed').click();
   test(document.querySelectorAll('#paperList .paper-card').length===2 && !!$('.query-incomplete') && $('[data-act="check"]').textContent==='重试查询','filter previous failed checks');
   size('retry controls');
   $('#btnRetry').click();
   test($('#retrySelected').disabled && document.querySelectorAll('[data-retry]:checked').length===0,'retry defaults to none');
   $('[data-retry]').click();
   test(!$('#retrySelected').disabled && $('#retrySelected').textContent.includes('(1)'),'retry exactly one');
   $('#selectFailed').click();
   test(document.querySelectorAll('[data-retry]:checked').length===2,'select visible failures');
   $('#selectFailed').click();
   test($('#retrySelected').disabled,'empty selection blocked');
   size('retry dialog');
   $('#modalClose').click();
   $('[data-filter="all"]').click();
   test((await message('run-check',{paperIds:[]})).result.ok===0,'empty retry never queries all');
   const {parseSnapshot}=await import(api.runtime.getURL('lib/snapshot.js'));
   const samples=[
   ['em','<table><tr><th>Manuscript Number</th><th>Title</th><th>Current Status</th></tr><tr><td>TEST-MR-003</td><td>Example only</td><td>With Editor</td></tr></table>', '', 'With Editor'],
   ['snapp','<h1>Test sample only</h1>当前状态 正在同行评审中 已有 2 位审稿人接受', 'https://submission.springernature.com/submission-details/00000000-0000-0000-0000-000000000000', 'Peer review — 2 accepted to review'],
   ['wiley','My dashboard An example manuscript Under Review Manuscript ID: TEST-MR-020 Publication: Example Submitted 19 May 2026', '', 'Under Review'],
   ['frontiers','Initial Validation 2. Editorial Assignment 5. Review Finalized 7. Final Decision <p>Manuscript ID: 1234 is in the editorial assignment stage</p>','','Editorial Assignment'],
   ['generic','<table><tr><td>Draft (TEST-MR-001)</td><td>Example only</td><td>Returned by Administrator on 22-Dec-2026</td></tr></table>','','Returned by Administrator (Draft)'],
   ['karger','<table><tr><td>TEST-MR-003</td><td>Example only</td><td>Under Review</td></tr></table>','','Under Review'],
   ];
   for(const [platform,html,url,expected] of samples) test(parseSnapshot(platform,html,url).items[0]?.status===expected,'fixture '+platform);
   test(parseSnapshot('em','<a href="login.ashx">Login</a><iframe src="mainpage.html"></iframe>','https://www.editorialmanager.com/demo/default2.aspx').needLogin,'EM dynamic login shell');
   test(parseSnapshot('em','<div id="orcidAuthenticationLoginLinkCell"><a>Login using ORCID</a></div>','https://www.editorialmanager.com/demo/mainpage.html').needLogin,'EM nested ORCID login');
   test(parseSnapshot('em','<a href="process.aspx">Submissions Being Processed (1)</a>','https://www.editorialmanager.com/demo/AuthorMainMenu.aspx').folders?.length===1,'EM localized menu heading');
   const detailURL='https://submission.springernature.com/submission-details/ffffffff-1111-2222-3333-000000000000';
   test(parseSnapshot('snapp','<h1>Application Unavailable</h1>',detailURL).unavailable,'distinguish Snapp service outage');
   test(parseSnapshot('snapp','Enter your verification code. Current status Accepted',detailURL).challenge,'stop at a code request');
   const current='CURRENT STATUS Last update: 11 May 2026 Your submission is in peer review. We invited more than 3 reviewers. 2 reviewers have accepted. We received 1 reviewer report.';
   test(parseSnapshot('snapp',current,detailURL).items[0]?.status==='Peer review — invited more than 3 reviewer(s); 2 accepted to review; 1 report(s) received','Snapp report detail');
   test(parseSnapshot('snapp','Current status Decision in progress. Submission history Your submission is in peer review.',detailURL).items[0]?.status==='Decision in progress','avoid past Snapp events');
   test(parseSnapshot('snapp','Current status Loading',detailURL).items.length===0,'ignore incomplete Snapp label');
   test(parseSnapshot('em','<form name="loginForm" method="post"><input type="password"><input name="authorLogin"></form>','https://www.editorialmanager.com/demo/login.ashx').needLogin,'EM author login form');
   test(!api.runtime.getManifest().permissions.includes('cookies'),'no cookie removal permission');
   test(parseSnapshot('generic','<input type="password">').needLogin,'login page');
   test(parseSnapshot('frontiers','<script>accepted for publication</script>1. Initial Validation 5. Review Finalized').emptyShell,'ignore scripts and inactive steps');
   const examples=await import(api.runtime.getURL('data/presets.js'));
   const {canCheck}=await import(api.runtime.getURL('lib/constants.js'));
   test(!examples.PRESET_PAPERS.some(canCheck),'examples remain local');
   test(!window.errors.length,'no unhandled UI errors');
   $('[data-tab="papers"]').click();
  } catch(err) {result.failure=String(err);result.where=err.stack; result.info=$('#toast')?.textContent;}
  result.errors=window.errors;
  return JSON.stringify(result);
}
