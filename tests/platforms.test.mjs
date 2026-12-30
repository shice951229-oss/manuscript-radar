import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetName, releasePlatform } from '../lib/releases.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const build = join(root, 'tools', 'build.mjs');

async function bundle(temp, target) {
  const dir = join(temp, '扩展 目录', target);
  execFileSync(process.execPath, [build, target, dir], {cwd:temp});
  const contents = new Map();
  for (const entry of await readdir(dir, {recursive:true, withFileTypes:true})) {
    if (entry.isDirectory()) continue;
    assert.ok(entry.isFile());
    const path = join(entry.parentPath,entry.name);
    const relative = path.slice(dir.length + 1).replaceAll('\\','/');
    assert.doesNotMatch(relative, /(?:^|\/)\.|backup|^tests|^tools|^assets|[<>:"|?*]/i);
    assert.equal(win32.relative('C:\\Radar', win32.resolve('C:\\Radar', relative)).replaceAll('\\','/'),relative);
    contents.set(relative,await readFile(path));
  }
  const manifest = JSON.parse(contents.get('manifest.json'));
  const entries = [manifest.action.default_popup, manifest.options_ui.page, ...Object.values(manifest.icons),
    manifest.background.service_worker || manifest.background.scripts[0], 'ui/updates.js','lib/releases.js'];
  for (const name of entries) assert.ok(contents.has(name), name);
  for (const name of [manifest.action.default_popup,manifest.options_ui.page]) {
    assert.match(contents.get(name).toString(), /script src="updates\.js" type="module"/);
  }
  return { contents, manifest };
}

test('Windows and macOS Chromium builds share every file and the same version', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'radar-build-'));
  t.after(() => rm(temp, {recursive:true,force:true}));
  const windows = await bundle(temp, 'windows');
  const mac = await bundle(temp, 'ego-lite');
  const safari = await bundle(temp, 'safari');
  assert.deepEqual(windows.contents,mac.contents);
  assert.equal(windows.manifest.version, safari.manifest.version);
  assert.equal(windows.manifest.manifest_version,3);
  assert.equal(windows.manifest.background.service_worker, 'background.js');
  assert.ok(windows.contents.has('offscreen.html') && windows.contents.has('offscreen.js'));
  assert.ok(!safari.contents.has('offscreen.html') && !safari.contents.has('offscreen.js'));
  assert.equal(safari.manifest.background.persistent,false);
  for (const [path,bytes] of safari.contents) {
    if (path!=='manifest.json') assert.deepEqual(bytes, windows.contents.get(path),path);
  }
  for (const [pack,os,platform] of [[windows,'Win32','Windows'],[mac,'MacIntel','ego-lite'],[safari,'MacIntel','Safari']]) {
    assert.equal(releasePlatform(pack.manifest,os),platform);
    assert.equal(assetName(platform,pack.manifest.version),'Manuscript-Radar-'+platform+'-v'+windows.manifest.version+'.zip');
    assert.ok(!pack.manifest.host_permissions.some(p=>p.includes('github')));
  }
});
