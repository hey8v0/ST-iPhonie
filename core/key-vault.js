// Encrypted key vault in the tavern user's folder (st-iphonie-keys.json).
// Keys are encrypted locally with PBKDF2-SHA-256 (310,000 rounds) -> AES-GCM-256 using a fresh 96-bit IV on every write.
// Neither plaintext keys nor the master password ever leave the browser; only the ciphertext and readable engine names
// are stored in the tavern, so a fresh browser (after clearing cache or switching devices) can prompt once to restore all keys.
import { KEY_ENGINES, validateKey } from './keys.js';

export const KEY_VAULT_FILE = 'st-iphonie-keys.json';
export const KEY_VAULT_FORMAT = 1;
export const VAULT_PASSWORD_MIN = 6;
export const VAULT_KDF_ROUNDS = 310000;
export const NEEDS_SECURE_VAULT = '加密同步密钥要用 localhost 或 HTTPS 地址打开酒馆（局域网 http 地址下浏览器不提供加密功能）';

const fail = (message, code = 'KEY_VAULT') => Object.assign(new Error(message), { code });
const b64 = bytes => { let text = ''; for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(text); };
const unb64 = text => Uint8Array.from(atob(String(text)), c => c.charCodeAt(0));

export const vaultCryptoAvailable = () => Boolean(globalThis.crypto?.subtle && globalThis.crypto?.getRandomValues);

/** Filters a key map/object down to valid non-empty keys of known engines. */
export function cleanVaultKeys(input) {
  const out = {};
  const entries = input instanceof Map ? [...input.entries()] : Object.entries(input && typeof input === 'object' ? input : {});
  for (const [engine, raw] of entries) {
    if (!KEY_ENGINES.includes(engine)) continue;
    const text = String(raw ?? '').trim();
    if (!text) continue;
    try {
      const valid = validateKey(engine, text);
      if (valid) out[engine] = valid;
    } catch { /* ignore invalid entries */ }
  }
  return out;
}

/** Derives a non-extractable AES-GCM-256 key from the master password and a salt (fresh random salt when omitted). */
export async function deriveVaultMaterial(password, { salt = null, rounds = VAULT_KDF_ROUNDS } = {}) {
  if (!vaultCryptoAvailable()) throw fail(NEEDS_SECURE_VAULT, 'NO_CRYPTO');
  const pass = String(password || '');
  if (pass.length < VAULT_PASSWORD_MIN) throw fail(`主密码至少 ${VAULT_PASSWORD_MIN} 位`, 'WEAK_PASSWORD');
  const saltBytes = salt instanceof Uint8Array ? salt : typeof salt === 'string' ? unb64(salt) : crypto.getRandomValues(new Uint8Array(16));
  const iterations = Math.max(100000, Math.trunc(Number(rounds) || VAULT_KDF_ROUNDS));
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  return { key, salt: saltBytes, saltB64: b64(saltBytes), rounds: iterations };
}

/** Encrypts a key map with derived material and a fresh random 12-byte IV. */
export async function sealKeyVault(keys, material, { device = '', deviceName = '', now = Date.now } = {}) {
  if (!vaultCryptoAvailable()) throw fail(NEEDS_SECURE_VAULT, 'NO_CRYPTO');
  if (!material?.key || !material.saltB64) throw fail('密钥保险箱尚未解锁', 'LOCKED');
  const clean = cleanVaultKeys(keys);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(clean));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, material.key, plain));
  const updatedAt = Number(now()) || Date.now();
  return {
    app: 'ST-iPhonie',
    kind: 'key-vault',
    format: KEY_VAULT_FORMAT,
    updatedAt,
    device: String(device || ''),
    deviceName: String(deviceName || ''),
    sealed: {
      kdf: 'PBKDF2-SHA-256',
      rounds: Number(material.rounds) || VAULT_KDF_ROUNDS,
      cipher: 'AES-GCM',
      salt: material.saltB64,
      iv: b64(iv),
      data: b64(encrypted),
      engines: Object.keys(clean),
    },
  };
}

/** Parses and validates st-iphonie-keys.json without decrypting it. */
export function parseKeyVault(raw) {
  let doc;
  try { doc = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { throw fail('酒馆里的加密密钥文件损坏了（st-iphonie-keys.json）', 'CORRUPT'); }
  if (!doc || doc.app !== 'ST-iPhonie' || doc.kind !== 'key-vault') throw fail('酒馆里的 st-iphonie-keys.json 不是小手机的加密密钥文件', 'INVALID');
  if (!Number.isInteger(doc.format) || doc.format < 1) throw fail('加密密钥文件格式无效', 'INVALID');
  if (doc.format > KEY_VAULT_FORMAT) throw fail('酒馆里的加密密钥来自更新版本的插件，请先更新插件', 'NEWER_FORMAT');
  const s = doc.sealed;
  if (!s || typeof s.data !== 'string' || !s.data || typeof s.salt !== 'string' || !s.salt || typeof s.iv !== 'string' || !s.iv) {
    throw fail('酒馆里的加密密钥内容不完整', 'CORRUPT');
  }
  const engines = Array.isArray(s.engines) ? s.engines.filter(e => KEY_ENGINES.includes(e)) : [];
  return {
    format: doc.format,
    updatedAt: Number(doc.updatedAt) || 0,
    device: String(doc.device || ''),
    deviceName: String(doc.deviceName || ''),
    sealed: {
      kdf: String(s.kdf || 'PBKDF2-SHA-256'),
      rounds: Number(s.rounds) || VAULT_KDF_ROUNDS,
      cipher: String(s.cipher || 'AES-GCM'),
      salt: s.salt,
      iv: s.iv,
      data: s.data,
      engines,
    },
    engines,
  };
}

/** Safe metadata summary (no ciphertext or secrets) for UI display. */
export function inspectKeyVaultDoc(doc) {
  if (!doc) return null;
  const engines = Array.isArray(doc.engines) ? [...doc.engines] : [];
  return {
    updatedAt: Number(doc.updatedAt) || 0,
    device: String(doc.device || ''),
    deviceName: String(doc.deviceName || ''),
    engines,
    count: engines.length,
    salt: String(doc.sealed?.salt || ''),
    rounds: Number(doc.sealed?.rounds) || VAULT_KDF_ROUNDS,
  };
}

/** Checks whether a cached non-extractable CryptoKey matches the remote vault's KDF parameters. */
export function materialMatchesDoc(material, doc) {
  if (!material?.key || !doc?.sealed) return false;
  return material.saltB64 === doc.sealed.salt && (Number(material.rounds) || VAULT_KDF_ROUNDS) === (Number(doc.sealed.rounds) || VAULT_KDF_ROUNDS);
}

/** Decrypts a parsed vault document using either a password string or matching cached material. */
export async function openKeyVault(doc, passwordOrMaterial) {
  if (!vaultCryptoAvailable()) throw fail(NEEDS_SECURE_VAULT, 'NO_CRYPTO');
  const parsed = doc?.sealed ? doc : parseKeyVault(doc);
  let material;
  if (typeof passwordOrMaterial === 'string') {
    if (!passwordOrMaterial) throw fail('请输入主密码', 'EMPTY_PASSWORD');
    material = await deriveVaultMaterial(passwordOrMaterial, { salt: parsed.sealed.salt, rounds: parsed.sealed.rounds });
  } else if (materialMatchesDoc(passwordOrMaterial, parsed)) {
    material = passwordOrMaterial;
  } else {
    throw fail('加密密钥参数已变更，请重新输入主密码', 'SALT_MISMATCH');
  }
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(parsed.sealed.iv) }, material.key, unb64(parsed.sealed.data));
    const decoded = JSON.parse(new TextDecoder().decode(plain));
    return { keys: cleanVaultKeys(decoded), material };
  } catch (error) {
    if (error?.code === 'KEY_VAULT' || error?.code === 'NO_CRYPTO') throw error;
    throw fail('主密码不对，密钥没有恢复', 'WRONG_PASSWORD');
  }
}
