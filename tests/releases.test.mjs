import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ENDPOINT, KEY, LATEST, RELEASE_ALARM, REPO, assetName, compareVersions, createReleaseService,
  packageLink, parseRelease, releasePlatform, releaseVersion, releaseView,
} from '../lib/releases.js';

const day = 86400000;
const targets = ['Windows', 'ego-lite', 'Safari'];
function fixture(tag = 'v1.2.29') {
  return {
    tag_name: tag, draft: false, prerelease: false, html_url: REPO + '/releases/tag/' + tag,
    assets: targets.map(platform => {
      const name = assetName(platform, tag);
      return { name, state: 'uploaded', size: 1234, browser_download_url: REPO + '/releases/download/' + tag + '/' + name };
    }),
  };
}

function harness(initial = {}) {
  const log = { calls: [], notices: [], alarms: new Map(), now: 1767000000000, release: fixture() };
  let cache = structuredClone(initial);
  const api = {
    runtime: { getManifest: () => ({ version: '1.2.28' }) },
    storage: { local: {
      get: async k => { assert.equal(k, KEY); return { [k]: structuredClone(cache) }; },
      set: async values => {
        assert.deepEqual(Object.keys(values), [KEY]);
        cache = structuredClone(values[KEY]);
      },
    } },
    alarms: {
      create: async (name, options) => log.alarms.set(name, options),
      clear: async name => log.alarms.delete(name),
    },
    notifications: { create: async (id, params) => log.notices.push({id, params}) },
  };
  const client = createReleaseService(api, {
    request: async (url, params) => {
      log.calls.push({url, params});
      if (log.reject) throw new Error('synthetic connection error');
      return { ok: !log.http, status: log.http || 200, json: async () => log.release };
    },
    clock: () => log.now,
  });
  return { api, log, run: client.perform, cache: () => structuredClone(cache) };
}

test('two- to four-part extension versions sort numerically', () => {
  assert.equal(compareVersions('1.2.27.2', 'v1.2.28'), -1);
  assert.equal(compareVersions('v1.10', '1.9.65535.1'), 1);
  assert.equal(compareVersions('1.2.28', 'v1.2.28.0'), 0);
  assert.equal(compareVersions('1.2.28.1', '1.2.28'), 1);
  for (const value of [null, {}, ['1.2'], '', 'v1.2.3-beta', '1.0+test', 'v1.02', '1.65536', 'v1', '1.2.3.4.5', '1.2/path']) {
    assert.equal(releaseVersion(value), null);
    assert.throws(() => compareVersions(value, '1.0'));
  }
});

test('only public, final releases of this exact repository qualify', () => {
  assert.deepEqual(parseRelease(fixture()), {tag:'v1.2.29', packages:targets});
  for (const patch of [{draft:true}, {prerelease:true}, {tag_name:'v1.3.0-rc1'}, {assets:{}},
    {html_url:'https://example.invalid'}, {tag_name:'1.2.29'}, {html_url:REPO+'/releases/tag/v1.2.290'}]) {
    assert.throws(() => parseRelease({...fixture(), ...patch}));
  }
  assert.throws(() => parseRelease(null));
  assert.throws(() => parseRelease({message:'No such release'}));
});

test('only exact, uploaded package URLs are offered, with a safe fallback', () => {
  const f = fixture();
  f.assets[0].state = 'open';
  f.assets[1].size = 0;
  f.assets[2].browser_download_url = 'https://example.invalid/redirect.zip';
  const view = releaseView(parseRelease(f), '1.2.28');
  assert.equal(view.newer, true);
  assert.deepEqual(view.packages, []);
  for (const target of targets) assert.equal(packageLink(view,target), null);
  assert.equal(view.page, f.html_url);
  assert.equal(releaseView({tag:'../bad'}, '1.2.28').page, LATEST);
  assert.throws(() => assetName('bad/path','1.2'));
});

test('Windows Edge, Chrome and ego lite select Windows while WebKit uses Safari', () => {
  const view = releaseView(parseRelease(fixture()),'1.2.27.2');
  const mv3 = {background:{service_worker:'background.js'}};
  for (const win of ['Win32', 'Win64', 'Windows', 'Windows ARM64']) assert.equal(releasePlatform(mv3,win),'Windows');
  assert.equal(releasePlatform(mv3,'MacIntel'),'ego-lite');
  assert.equal(releasePlatform(mv3,'Darwin'),'ego-lite');
  assert.equal(releasePlatform({background:{scripts:['background.js']}},'MacIntel'),'Safari');
  for (const [n,target] of targets.entries()) assert.equal(packageLink(view,target),fixture().assets[n].browser_download_url);
  for (const local of ['1.2.29', '1.2.29.1', '1.3.0']) {
    const current = releaseView(parseRelease(fixture()),local);
    assert.equal(current.show,false);
    assert.equal(packageLink(current,'Windows'),null);
  }
});

test('startup is quiet before use, simultaneous visits make one credential-free request per day', async () => {
  const {log,run} = harness();
  await run('status');
  await run('startup');
  assert.equal(log.calls.length,0);
  assert.equal(log.alarms.size,0);
  const results = await Promise.all([run('auto'),run('auto'),run('startup')]);
  assert.ok(results.every(v => v.show && v.latest === '1.2.29'));
  assert.equal(log.calls.length,1);
  const [{url,params}] = log.calls;
  assert.equal(url, ENDPOINT);
  assert.equal(new URL(url).search, '');
  assert.equal(params.method,'GET');
  assert.equal(params.redirect,'error');
  assert.equal(params.credentials,'omit');
  assert.equal(params.referrerPolicy,'no-referrer');
  assert.deepEqual(params.headers,{Accept:'application/vnd.github+json'});
  assert.ok(!params.body && !params.signal.aborted);
  assert.equal(log.notices.length,1);
  assert.equal(log.notices[0].id,'mr-version');
  assert.deepEqual(log.alarms.get(RELEASE_ALARM),{when:log.now+day});
  log.now += day-1;
  await run('auto');
  assert.equal(log.calls.length,1);
  log.now++;
  await run('startup');
  assert.equal(log.calls.length,2);
  assert.equal(log.notices.length,1);
});

test('a reminder expires in seven days, and a different release is not suppressed', async () => {
  const {run,log} = harness();
  const original = await run('auto');
  assert.equal((await run('snooze',original.tag)).show,false);
  log.now += day*7-1;
  assert.equal((await run('auto')).paused,true);
  log.now++;
  assert.equal((await run('status')).show,true);
  await run('snooze',original.tag);
  log.release = fixture('v1.2.30');
  log.now += day;
  const newer = await run('auto');
  assert.ok(newer.show && !newer.paused && newer.latest==='1.2.30');
  assert.equal(log.notices.length,2);
  await assert.rejects(run('snooze',original.tag));
});

test('disabling stops alarms and checks, including after restart, without blocking manual checks', async () => {
  const {run,log,cache} = harness();
  await run('auto');
  assert.equal((await run('enabled',false)).show,false);
  assert.equal(log.alarms.size,0);
  log.now += day*2;
  await run('auto');
  await run('startup');
  assert.equal(log.calls.length,1);
  const second = harness(cache());
  await second.run('startup');
  assert.equal(second.log.calls.length,0);
  assert.equal((await run('manual')).newer,true);
  assert.equal(log.calls.length,2);
  assert.equal(log.notices.length,1);
  assert.equal(log.alarms.size,0);
  assert.equal((await run('enabled',true)).show,true);
  assert.equal(log.alarms.size,1);
  await assert.rejects(run('enabled',0));
  await assert.rejects(run('unrecognized'));
});

test('offline, rate limit or malformed data never erase a verified update', async () => {
  const {run,log} = harness();
  log.reject = true;
  const offline = await run('auto');
  assert.ok(!offline.latest && !offline.checkedAt && offline.issue === 'network');
  await run('auto');
  assert.equal(log.calls.length,1);
  log.reject = false;
  const ok = await run('manual');
  assert.ok(ok.show && !ok.issue);
  log.now += day;
  for (const code of [403,429,500]) {
    log.http = code;
    const failed = await run('manual');
    assert.equal(failed.issue,code===500?'network':'rate');
    assert.equal(failed.checkedAt,ok.checkedAt);
    assert.equal(failed.tag,ok.tag);
  }
  log.http = null;
  log.release = {html_url:'https://example.invalid'};
  const invalid = await run('manual');
  assert.equal(invalid.issue,'format');
  assert.ok(invalid.show && invalid.tag===ok.tag);
  assert.equal(log.notices.length,0);
  log.release = fixture('v1.2.28');
  const recovered = await run('manual');
  assert.ok(!recovered.newer && !recovered.issue);
});

test('WebKit without notification support and disabled alarms still shows the banner', async () => {
  const {run,api} = harness();
  delete api.notifications;
  delete api.alarms;
  const result = await run('auto');
  assert.ok(result.newer && result.show && !result.issue);
});

test('a local maintenance build does not prompt a downgrade or hide the next official version',()=>{
  const old=releaseView(parseRelease(fixture('v1.2.29')),'1.2.29.1');
  assert.equal(old.show,false);
  assert.equal(packageLink(old,'ego-lite'),null);
  const next=releaseView(parseRelease(fixture('v1.2.30')),'1.2.29.1');
  assert.equal(next.show,true);
  assert.ok(packageLink(next,'Windows')?.endsWith('Windows-v1.2.30.zip'));
  assert.ok(packageLink(next,'ego-lite')?.endsWith('ego-lite-v1.2.30.zip'));
});
