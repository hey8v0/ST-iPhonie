// Safe, path-traversal-proof, atomic JSON & binary persistence under <companionRoot>/data/.
// Reusable by Bilibili, Music, future Game backends, and persistent storage/voice cache modules.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHttpError } from './router.mjs';

const SAFE_SEGMENT = /^[a-zA-Z0-9._-]{1,80}$/;

function sanitizePart(part, label = 'key') {
  const s = String(part || '').trim();
  if (!SAFE_SEGMENT.test(s) || s === '.' || s === '..') {
    throw createHttpError(400, `无效的存储标识 (${label})`);
  }
  return s;
}

export function createStore(dataDir) {
  const root = path.resolve(dataDir);
  fs.mkdirSync(root, { recursive: true });

  function resolveInside(...parts) {
    const clean = parts.map((p, i) => sanitizePart(p, i === 0 ? 'namespace' : 'key'));
    const target = path.resolve(root, ...clean);
    if (!target.startsWith(root + path.sep) && target !== root) {
      throw createHttpError(400, '非法存储路径');
    }
    return target;
  }

  async function writeAtomic(filePath, data, { mode } = {}) {
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomUUID()}`;
    try {
      await fsp.writeFile(tmp, data, mode ? { mode } : undefined);
      await fsp.rename(tmp, filePath);
    } catch (err) {
      await fsp.unlink(tmp).catch(() => {});
      throw err;
    }
  }

  async function readJson(ns, key, fallback = null) {
    const file = resolveInside(ns, `${sanitizePart(key)}.json`);
    let raw;
    try {
      raw = await fsp.readFile(file, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return fallback;
      throw err;
    }
    try {
      return JSON.parse(raw);
    } catch (err) {
      if (err instanceof SyntaxError) {
        await fsp.rename(file, `${file}.corrupt.${Date.now()}`).catch(() => {});
        return fallback;
      }
      throw err;
    }
  }

  async function writeJson(ns, key, value, options = {}) {
    const file = resolveInside(ns, `${sanitizePart(key)}.json`);
    const text = JSON.stringify(value, null, 2) + '\n';
    await writeAtomic(file, text, options);
    return true;
  }

  async function deleteJson(ns, key) {
    const file = resolveInside(ns, `${sanitizePart(key)}.json`);
    try {
      await fsp.unlink(file);
      return true;
    } catch (err) {
      if (err?.code === 'ENOENT') return false;
      throw err;
    }
  }

  async function listKeys(ns) {
    const dir = resolveInside(ns);
    try {
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      return entries
        .filter(e => e.isFile() && e.name.endsWith('.json'))
        .map(e => e.name.slice(0, -5))
        .sort();
    } catch (err) {
      if (err?.code === 'ENOENT') return [];
      throw err;
    }
  }

  async function readBlob(ns, key) {
    const file = resolveInside(ns, key);
    try {
      return await fsp.readFile(file);
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    }
  }

  async function writeBlob(ns, key, buffer) {
    const file = resolveInside(ns, key);
    await writeAtomic(file, buffer);
    return true;
  }

  return {
    root,
    writeAtomic,
    readJson,
    writeJson,
    deleteJson,
    listKeys,
    readBlob,
    writeBlob,
  };
}
