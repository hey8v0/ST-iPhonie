// Disk-backed persistence module for ST-iPhonie Companion:
// 1. Paid TTS voice cache mirror (/storage/voice/:key) so clearing browser cache NEVER loses generated audio.
// 2. Large-file vault (/storage/vault/:bucket/:name) without SillyTavern's 50MB upload cap.
// 3. Rolling 7-day snapshots (/storage/snapshots) with automatic scheduled retention pruning.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHttpError } from '../../lib/router.mjs';

const SAFE_KEY = /^[a-zA-Z0-9._-]{4,128}$/;
const SAFE_BUCKET = /^[a-zA-Z0-9_-]{1,40}$/;
const MAX_VOICE_BYTES = 25 * 1024 * 1024;
const MAX_VAULT_BYTES = 200 * 1024 * 1024;
const MAX_SNAPSHOTS = 14;

function cleanKey(raw, label = 'key') {
  const s = String(raw || '').trim();
  if (!SAFE_KEY.test(s) || s === '.' || s === '..' || s.includes('..')) {
    throw createHttpError(400, `无效的 ${label}`);
  }
  return s;
}

function cleanBucket(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!SAFE_BUCKET.test(s) || ['secrets', 'system'].includes(s)) {
    throw createHttpError(400, '无效的存储桶名称');
  }
  return s;
}

async function dirStats(dir) {
  let count = 0, bytes = 0;
  try {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isFile()) {
        const st = await fsp.stat(full).catch(() => null);
        if (st) { count++; bytes += st.size; }
      } else if (entry.isDirectory()) {
        const sub = await dirStats(full);
        count += sub.count; bytes += sub.bytes;
      }
    }
  } catch { /* dir absent */ }
  return { count, bytes };
}

export async function registerStorageModule(router, ctx) {
  const baseDir = path.join(ctx.store.root, 'storage');
  const voiceDir = path.join(baseDir, 'voice-cache');
  const vaultDir = path.join(baseDir, 'vault');
  const snapDir = path.join(baseDir, 'snapshots');
  fs.mkdirSync(voiceDir, { recursive: true });
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.mkdirSync(snapDir, { recursive: true });

  async function pruneSnapshots() {
    try {
      const files = (await fsp.readdir(snapDir))
        .filter(f => f.endsWith('.json'))
        .sort();
      while (files.length > MAX_SNAPSHOTS) {
        const oldest = files.shift();
        if (oldest) await fsp.unlink(path.join(snapDir, oldest)).catch(() => {});
      }
    } catch { /* ignore */ }
  }

  // Daily snapshot retention sweep managed by lifecycle-safe scheduler
  ctx.scheduler.every('storage.snapshot.prune', 6 * 3600 * 1000, pruneSnapshots);

  // ---------- Overview Stats ----------
  router.get('/stats', async ({ json }) => {
    const [voice, vault, snapshots] = await Promise.all([
      dirStats(voiceDir),
      dirStats(vaultDir),
      dirStats(snapDir),
    ]);
    json({ ok: true, voice, vault, snapshots, maxSnapshots: MAX_SNAPSHOTS });
  });

  // ---------- Voice Cache Mirror (never lose paid TTS!) ----------
  router.get('/voice/:key', async ({ params, res }) => {
    const key = cleanKey(params.key, 'voice key');
    const binPath = path.join(voiceDir, `${key}.bin`);
    const metaPath = path.join(voiceDir, `${key}.meta.json`);
    let buf;
    try { buf = await fsp.readFile(binPath); }
    catch { throw createHttpError(404, '硬盘上未找到该语音缓存'); }
    let mime = 'audio/mpeg';
    try {
      const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
      if (meta?.type) mime = String(meta.type);
    } catch {}
    res.statusCode = 200;
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Length', String(buf.byteLength));
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.end(buf);
  });

  router.put('/voice/:key', async ({ params, req, readRaw, json }) => {
    const key = cleanKey(params.key, 'voice key');
    const buf = await readRaw(MAX_VOICE_BYTES);
    if (!buf.byteLength) throw createHttpError(400, '空的语音文件');
    const type = String(req.headers?.['content-type'] || 'audio/mpeg').split(';')[0].trim();
    const binPath = path.join(voiceDir, `${key}.bin`);
    const metaPath = path.join(voiceDir, `${key}.meta.json`);
    await ctx.store.writeAtomic(binPath, buf);
    await ctx.store.writeAtomic(metaPath, JSON.stringify({ key, type, bytes: buf.byteLength, savedAt: Date.now() }) + '\n');
    json({ ok: true, key, bytes: buf.byteLength, type });
  });

  router.delete('/voice/:key', async ({ params, json }) => {
    const key = cleanKey(params.key, 'voice key');
    await fsp.unlink(path.join(voiceDir, `${key}.bin`)).catch(() => {});
    await fsp.unlink(path.join(voiceDir, `${key}.meta.json`)).catch(() => {});
    json({ ok: true, key });
  });

  // ---------- Large-File Vault (photos, sprites, books > 50MB, paint works) ----------
  router.get('/vault/:bucket', async ({ params, json }) => {
    const bucket = cleanBucket(params.bucket);
    const dir = path.join(vaultDir, bucket);
    let files = [];
    try {
      for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
        if (!e.isFile()) continue;
        const st = await fsp.stat(path.join(dir, e.name)).catch(() => null);
        if (st) files.push({ name: e.name, bytes: st.size, updatedAt: Math.round(st.mtimeMs) });
      }
    } catch {}
    json({ ok: true, bucket, files: files.sort((a, b) => b.updatedAt - a.updatedAt) });
  });

  router.get('/vault/:bucket/:name', async ({ params, res }) => {
    const bucket = cleanBucket(params.bucket);
    const name = cleanKey(params.name, 'file name');
    const file = path.join(vaultDir, bucket, name);
    let buf;
    try { buf = await fsp.readFile(file); }
    catch { throw createHttpError(404, '未找到文件'); }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(buf.byteLength));
    res.end(buf);
  });

  router.put('/vault/:bucket/:name', async ({ params, readRaw, json }) => {
    const bucket = cleanBucket(params.bucket);
    const name = cleanKey(params.name, 'file name');
    const buf = await readRaw(MAX_VAULT_BYTES);
    const dir = path.join(vaultDir, bucket);
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, name);
    await ctx.store.writeAtomic(file, buf);
    json({ ok: true, bucket, name, bytes: buf.byteLength });
  });

  // ---------- Rolling Snapshots (auto-pruned, one-tap restore) ----------
  router.get('/snapshots', async ({ json }) => {
    let items = [];
    try {
      for (const f of (await fsp.readdir(snapDir)).filter(x => x.endsWith('.json')).sort().reverse()) {
        const st = await fsp.stat(path.join(snapDir, f)).catch(() => null);
        if (st) items.push({ id: f.slice(0, -5), bytes: st.size, createdAt: Math.round(st.mtimeMs) });
      }
    } catch {}
    json({ ok: true, snapshots: items });
  });

  router.post('/snapshots', async ({ readJson, json }) => {
    const body = await readJson(30 * 1024 * 1024);
    const label = String(body?.label || 'auto').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 32) || 'auto';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23);
    const uniq = crypto.randomBytes(3).toString('hex');
    const id = `${stamp}_${uniq}_${label}`;
    const file = path.join(snapDir, `${id}.json`);
    const payload = JSON.stringify({ id, label, createdAt: Date.now(), data: body?.data ?? body });
    await ctx.store.writeAtomic(file, payload);
    await pruneSnapshots();
    ctx.events.emit('storage.snapshot', { id, bytes: Buffer.byteLength(payload) });
    json({ ok: true, id, bytes: Buffer.byteLength(payload) });
  });

  router.get('/snapshots/:id', async ({ params, json }) => {
    const id = cleanKey(params.id, 'snapshot id');
    let raw;
    try { raw = await fsp.readFile(path.join(snapDir, `${id}.json`), 'utf8'); }
    catch { throw createHttpError(404, '快照不存在'); }
    let snapshot;
    try { snapshot = JSON.parse(raw); }
    catch { throw createHttpError(500, '快照文件已损坏，无法解析'); }
    json({ ok: true, snapshot });
  });

  return {
    id: 'storage',
    name: '硬盘持久化与语音缓存',
    version: '1.0.0',
    mountPath: 'storage',
    capabilities: ['storage', 'storage.voice', 'storage.vault', 'storage.snapshots'],
  };
}
