import { webext } from './webext.js';
// Clean-room local encrypted credential vault using Web Crypto API (AES-GCM 256)
// The device key is non-exportable and lives solely in this extension's IndexedDB.
// Supports unlimited multi-account credentials (multiple ORCIDs, per-journal EM accounts, Frontiers, etc.).

const DB_NAME = 'manuscript-radar-vault-v1';
const DB_STORE = 'keys';
const STORAGE_KEY = 'mr_vault_enc';
const BACKUP_FORMAT = 'manuscript-radar-backup';
const PBKDF2_ITERATIONS = 310000;

function openKeyDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbOp(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, mode);
    const req = fn(tx.objectStore(DB_STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

let cachedKeyPromise = null;
function getDeviceKey(create = false) {
  if (!cachedKeyPromise) {
    cachedKeyPromise = (async () => {
      const db = await openKeyDb();
      let key = await idbOp(db, 'readonly', (s) => s.get('device-key'));
      if (!key && !create) {
        cachedKeyPromise = null;
        return null;
      }
      if (!key) {
        key = await crypto.subtle.generateKey(
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt']
        );
        await idbOp(db, 'readwrite', (s) => s.put(key, 'device-key'));
      }
      return key;
    })().catch((err) => {
      cachedKeyPromise = null;
      throw err;
    });
  }
  return cachedKeyPromise;
}

function bytesToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(out);
}

function base64ToBytes(str) {
  const bin = atob(str);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function readSecretMap() {
  const stored = await webext.storage.local.get(STORAGE_KEY);
  const blob = stored[STORAGE_KEY];
  if (blob == null) return {};
  if (!blob.iv || !blob.ct) throw new Error('密码库不完整，已保留原数据。请从备份恢复。');
  const key = await getDeviceKey(false);
  if (!key) throw new Error('当前浏览器缺少本机密码库密钥，已保留原数据。请从备份恢复。');
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(blob.iv) },
      key,
      base64ToBytes(blob.ct)
    );
    const parsed = JSON.parse(new TextDecoder().decode(plain));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new Error('本机密钥无法解密已保存的密码库，请重新录入或从备份恢复。');
  }
}

async function writeSecretMap(map) {
  const key = await getDeviceKey(true);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(map));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  await webext.storage.local.set({
    [STORAGE_KEY]: { v: 1, iv: bytesToBase64(iv), ct: bytesToBase64(ct), updatedAt: Date.now() },
  });
}

/** Save or update a secret for an accountId. */
export async function setAccountSecret(accountId, { username, password }) {
  if (!accountId) throw new Error('accountId required');
  const map = await readSecretMap();
  map[accountId] = {
    username: (username || '').trim(),
    password: password || '',
    savedAt: Date.now(),
  };
  await writeSecretMap(map);
}

/** Get the secret { username, password, savedAt } for an accountId, or null. */
export async function getAccountSecret(accountId) {
  const map = await readSecretMap();
  return map[accountId] || null;
}

/** Return map of accountId -> boolean indicating whether a password is saved. */
export async function getSavedSecretFlags() {
  const map = await readSecretMap();
  const flags = {};
  for (const [id, entry] of Object.entries(map)) {
    flags[id] = !!(entry?.username && entry?.password);
  }
  return flags;
}

/** Remove a secret by accountId. */
export async function deleteAccountSecret(accountId) {
  const map = await readSecretMap();
  if (Object.hasOwn(map, accountId)) {
    delete map[accountId];
    await writeSecretMap(map);
  }
}

/** Export all secrets encrypted with a user-chosen passphrase. */
export async function exportSecretsEncrypted(passphrase) {
  if (!passphrase || passphrase.length < 8) {
    throw new Error('备份密码至少需要 8 位字符。');
  }
  const map = await readSecretMap();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(JSON.stringify(map))
  );
  return {
    format: BACKUP_FORMAT,
    v: 1,
    kdf: { iterations: PBKDF2_ITERATIONS, salt: bytesToBase64(salt) },
    iv: bytesToBase64(iv),
    ct: bytesToBase64(ct),
  };
}

/** Decrypt an encrypted backup secrets block with user passphrase and merge into local vault. */
export async function importSecretsEncrypted(blob, passphrase) {
  if (!blob || blob.format !== BACKUP_FORMAT || blob.v !== 1) {
    throw new Error('备份密文格式不正确。');
  }
  const salt = base64ToBytes(blob.kdf.salt);
  const iv = base64ToBytes(blob.iv);
  const ct = base64ToBytes(blob.ct);
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase || ''),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: blob.kdf.iterations || PBKDF2_ITERATIONS },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );
  let incoming;
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    incoming = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new Error('备份密码不正确或文件已损坏。');
  }
  const existing = await readSecretMap();
  let count = 0;
  for (const [id, entry] of Object.entries(incoming || {})) {
    if (entry?.username && entry?.password) {
      existing[id] = entry;
      count++;
    }
  }
  await writeSecretMap(existing);
  return count;
}

export async function clearVault() {
  await webext.storage.local.remove(STORAGE_KEY);
}
