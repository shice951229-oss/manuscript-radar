import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [target, directory] = process.argv.slice(2);
if (!['windows', 'ego-lite', 'safari'].includes(target) || !directory) {
  throw new Error('Usage: node tools/build.mjs windows|ego-lite|safari DESTINATION');
}
const dest = resolve(directory);
if (dest === resolve(root)) throw new Error('Choose a separate destination.');
const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
const files = [
  'LICENSE', 'background.js', 'content/autofill.js', 'content/em-login.js', 'lib/em-login.js', 'data/journals.js', 'data/presets.js',
  'content/wiley.js', 'lib/wiley.js', 'content/snapp.js', 'lib/snapp.js',
  'icons/16.png', 'icons/48.png', 'icons/128.png', 'lib/constants.js', 'lib/normalize.js',
  'lib/parsers.js', 'lib/parser-host.js', 'lib/snapshot.js', 'lib/store.js', 'lib/vault.js',
  'lib/webext.js', 'lib/releases.js', 'ui/updates.js', 'ui/dashboard.html', 'ui/dashboard.js', 'ui/popup.html', 'ui/popup.js', 'ui/styles.css',
];
if (target === 'safari') {
  delete manifest.minimum_chrome_version;
  manifest.background = { scripts: ['background.js'], type: 'module', persistent: false };
  manifest.permissions = manifest.permissions.filter((p) => !['offscreen', 'notifications', 'clipboardWrite'].includes(p));
} else {
  files.push('offscreen.html', 'offscreen.js');
}
for (const file of files) {
  const output = join(dest, file);
  await mkdir(dirname(output), {recursive:true});
  await copyFile(join(root, file), output);
}
await writeFile(join(dest, 'manifest.json'), JSON.stringify(manifest,null,2) + '\n');
console.log(target, manifest.version, files.length + 1, dest);
