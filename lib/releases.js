// Public, anonymous version checks. Nothing from the vault or paper list
// belongs in a release request. Do not use URLs or markup supplied by a release.
export const REPO = 'https://github.com/shice951229-oss/manuscript-radar';
export const LATEST = REPO + '/releases/latest';
export const ENDPOINT = 'https://api.github.com/repos/shice951229-oss/manuscript-radar/releases/latest';
export const KEY = 'mr_release_status_v1';
export const RELEASE_ALARM = 'mr-release-check';
const DAY = 86_400_000;
const TAG = /^v?((?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){1,3})$/;

export function releaseVersion(tag) {
  const value = typeof tag === 'string' && TAG.exec(tag)?.[1];
  if (!value || value.split('.').some(part => Number(part) > 65535)) return null;
  return value;
}

export function compareVersions(a, b) {
  const left = releaseVersion(a)?.split('.'), right = releaseVersion(b)?.split('.');
  if (!left || !right) throw new Error('Invalid version');
  for (let n = 0; n < 4; n++) {
    const diff = Number(left[n] || 0) - Number(right[n] || 0);
    if (diff) return Math.sign(diff);
  }
  return 0;
}

export function assetName(platform, version) {
  if (!['Windows', 'ego-lite', 'Safari'].includes(platform) || !releaseVersion(version)) throw new Error('Invalid package');
  return 'Manuscript-Radar-' + platform + '-v' + releaseVersion(version) + '.zip';
}

export function releasePlatform(manifest, system) {
  if (manifest.background?.scripts) return 'Safari';
  return /^win/i.test(system) ? 'Windows' : 'ego-lite';
}

export function parseRelease(json) {
  const tag = json?.tag_name, version = releaseVersion(tag);
  if (!version || json.draft !== false || json.prerelease !== false ||
      json.html_url !== REPO + '/releases/tag/' + tag || !Array.isArray(json.assets)) {
    throw new Error('Invalid release');
  }
  const packages = ['Windows', 'ego-lite', 'Safari'].filter(platform => {
    const name = assetName(platform, version);
    return json.assets.some(asset => asset?.name === name && asset.state === 'uploaded' && asset.size > 0
      && asset.browser_download_url === REPO + '/releases/download/' + tag + '/' + name);
  });
  return { tag, packages };
}

export function releaseView(state, installed, now = Date.now()) {
  const latest = releaseVersion(state.tag);
  const newer = !!latest && compareVersions(latest, installed) > 0;
  const paused = newer && state.snoozeTag === state.tag && state.snoozeUntil > now;
  return {
    installed, latest, newer, paused, enabled: state.enabled !== false,
    show: newer && !paused && state.enabled !== false,
    checkedAt: state.checkedAt || null, issue: state.issue || null,
    page: latest ? REPO + '/releases/tag/' + state.tag : LATEST,
    packages: latest && Array.isArray(state.packages) ? state.packages : [],
    tag: latest ? state.tag : null,
  };
}

export function packageLink(view, platform) {
  if (!view.newer || !view.packages.includes(platform) || releaseVersion(view.tag) !== view.latest) return null;
  return REPO + '/releases/download/' + view.tag + '/' + assetName(platform, view.latest);
}

// Serialize all read/modify/write operations across the popup and the options
// page. A second automatic request reuses the result of the first one.
export function createReleaseService(api, { request = globalThis.fetch, clock = Date.now } = {}) {
  const local = api.storage.local;
  const installed = api.runtime.getManifest().version;
  const read = async () => (await local.get(KEY))[KEY] || {};
  const save = state => local.set({ [KEY]: state });
  const view = state => releaseView(state, installed, clock());
  let queue = Promise.resolve();
  const enqueue = job => {
    const next = queue.then(job, job);
    queue = next.catch(() => {});
    return next;
  };
  async function check(state, manual) {
    const now = clock();
    if (!manual && state.enabled === false) return state;
    if (!manual && state.attemptedAt && now >= state.attemptedAt && now - state.attemptedAt < DAY) return state;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const next = { ...state, attemptedAt: now, issue: 'network' };
    try {
      const response = await request(ENDPOINT, {
        method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/vnd.github+json' },
      });
      if (response.status === 403 || response.status === 429) next.issue = 'rate';
      else if (response.ok) {
        next.issue = 'format';
        const release = parseRelease(await response.json());
        Object.assign(next, release, { checkedAt: now, issue: null });
        if (next.tag !== state.tag) {
          delete next.snoozeTag;
          delete next.snoozeUntil;
        }
      }
    } catch { /* Retain the previous verified version on a failure. */ }
    finally { clearTimeout(timer); }
    const info = view(next);
    const notify = !manual && !info.issue && info.show && next.notified !== next.tag && api.notifications?.create;
    if (notify) next.notified = next.tag;
    await save(next);
    if (notify) {
      try {
        await api.notifications.create('mr-version', {
          type: 'basic', iconUrl: 'icons/128.png',
          title: '科研投稿雷达 v' + info.latest + ' 已发布',
          message: '打开插件查看更新说明和适合当前平台的安装包。',
        });
      } catch { /* In-app notices still work without system notifications. */ }
    }
    return next;
  }
  // The alarm is independent of manuscript checks. Recreate a lost alarm on
  // startup, without resetting the due time each time the popup is opened.
  async function schedule(state) {
    if (!api.alarms?.create) return;
    try {
      if (state.enabled === false) await api.alarms.clear(RELEASE_ALARM);
      else if (state.attemptedAt) await api.alarms.create(RELEASE_ALARM, {
        when: Math.max(clock() + 60000, state.attemptedAt + DAY),
      });
    } catch { /* A new foreground visit can still check for releases. */ }
  }
  async function refresh(state, manual) {
    const next = await check(state, manual);
    await schedule(next);
    return view(next);
  }
  return {
    perform: (action, value) => action === 'status' ? read().then(view) : enqueue(async () => {
      const state = await read();
      if (action === 'auto') return refresh(state, false);
      if (action === 'manual') return refresh(state, true);
      if (action === 'startup') return state.attemptedAt ? refresh(state, false) : view(state);
      if (action === 'enabled' && typeof value === 'boolean') {
        state.enabled = value;
        await save(state);
        if (value) return refresh(state, false);
        await schedule(state);
      } else if (action === 'snooze' && value === state.tag && view(state).newer) {
        state.snoozeTag = state.tag;
        state.snoozeUntil = clock() + 7 * DAY;
        await save(state);
      } else throw new Error('不支持的更新选项');
      return view(state);
    }),
  };
}
