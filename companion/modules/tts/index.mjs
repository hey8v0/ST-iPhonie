// Optional free Edge-TTS module (OpenAI-compatible /tts/v1/audio/speech + /tts/voices).
// Dual strategy (zero npm dependencies):
//   1. Native Node TLS RFC 6455 WebSocket client with Edge Read Aloud Sec-MS-GEC v2 token,
//      proper Origin/User-Agent/MUID headers, automatic HTTP CONNECT proxy support, and
//      server-Date clock-skew retry on HTTP 403.
//   2. Automatic fallback to local `edge-tts` CLI if installed in PATH (e.g. `pip install edge-tts`).
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHttpError } from '../../lib/router.mjs';

const execFileAsync = promisify(execFile);
const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const CHROMIUM_FULL_VERSION = '143.0.3650.75';
const CHROMIUM_MAJOR_VERSION = CHROMIUM_FULL_VERSION.split('.')[0];
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`;
const EDGE_HOST = 'speech.platform.bing.com';
const EDGE_ORIGIN = 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold';
const EDGE_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR_VERSION}.0.0.0`;
const WIN_EPOCH_OFFSET = 11644473600;

export const EDGE_VOICES = Object.freeze([
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓（中文女声 · 温暖自然）', lang: 'zh-CN', gender: 'Female' },
  { id: 'zh-CN-YunxiNeural', name: '云希（中文男声 · 阳光青年）', lang: 'zh-CN', gender: 'Male' },
  { id: 'zh-CN-YunjianNeural', name: '云健（中文男声 · 沉稳解说）', lang: 'zh-CN', gender: 'Male' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊（中文女声 · 活泼少女）', lang: 'zh-CN', gender: 'Female' },
  { id: 'zh-CN-YunxiaNeural', name: '云夏（中文男声 · 少年）', lang: 'zh-CN', gender: 'Male' },
  { id: 'zh-CN-YunyangNeural', name: '云扬（中文男声 · 播音）', lang: 'zh-CN', gender: 'Male' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', name: '晓北（东北女声）', lang: 'zh-CN', gender: 'Female' },
  { id: 'zh-HK-HiuMaanNeural', name: '晓曼（粤语女声）', lang: 'zh-HK', gender: 'Female' },
  { id: 'zh-TW-HsiaoChenNeural', name: '晓臻（台湾女声）', lang: 'zh-TW', gender: 'Female' },
  { id: 'ja-JP-NanamiNeural', name: 'Nanami（日语女声）', lang: 'ja-JP', gender: 'Female' },
  { id: 'ja-JP-KeitaNeural', name: 'Keita（日语男声）', lang: 'ja-JP', gender: 'Male' },
  { id: 'en-US-AriaNeural', name: 'Aria（英语女声）', lang: 'en-US', gender: 'Female' },
  { id: 'en-US-GuyNeural', name: 'Guy（英语男声）', lang: 'en-US', gender: 'Male' },
]);

// ---------- Sec-MS-GEC v2 DRM (matching edge-tts >= 7.3.0) ----------
const SHA256_INITIAL = Uint32Array.from([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);
const SHA256_STATE = Uint32Array.from([
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a,
  0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2,
]);
const SHA256_SCHEDULE = Uint32Array.from([
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba,
  0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
  0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33,
  0xd258b060, 0x72766564,
]);
const SHA256_K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const SHA256_ADJ = 0xc9dc06a7;
const SHA256_BLOCK_K = Uint32Array.from(SHA256_K);
SHA256_BLOCK_K[14] = SHA256_ADJ;
const SHA256_S0_ADJ = 0x059c0b80;
const SHA256_S1_ADJ = 0x000b92c0;

const CS64_COEFFS = [
  [0xe82e91b1, 0xb32700d0], [0x44de24c6, 0x88dff51d],
  [0x3beb65bc, 0x29514038], [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5], [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6], [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da], [0xda79fa60, 0x207cc464],
  [0xbed20560, 0x3c3c74f3], [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1], [0xcb49e3c6, 0xc5626167],
];
const CS64_FACTOR = 0x82893933;
const CS64_ADJ0 = 0xf2f90b1a;
const CS64_ADJ1 = 0x0b1a0000;

const rotr = (v, n) => ((v >>> n) | (v << (32 - n))) >>> 0;
const rol16 = v => ((v << 16) | (v >>> 16)) >>> 0;
const sigma0 = v => (rotr(v, 7) ^ rotr(v, 18) ^ (v >>> 3)) >>> 0;
const sigma1 = v => (rotr(v, 17) ^ rotr(v, 19) ^ (v >>> 10)) >>> 0;
const Sigma0 = v => (rotr(v, 2) ^ rotr(v, 13) ^ rotr(v, 22)) >>> 0;
const Sigma1 = v => (rotr(v, 6) ^ rotr(v, 11) ^ rotr(v, 25)) >>> 0;

function sha256Rounds(state, w, firstRound = 0) {
  let [a, b, c, d, e, f, g, h] = state;
  const K = firstRound === 14 ? SHA256_BLOCK_K : SHA256_K;
  for (let i = firstRound; i < 64; i++) {
    const t1 = (h + Sigma1(e) + ((g ^ (e & (f ^ g))) >>> 0) + K[i] + w[i]) >>> 0;
    const t2 = (Sigma0(a) + (((a & b) | (c & (a | b))) >>> 0)) >>> 0;
    h = g; g = f; f = e; e = (d + t1) >>> 0;
    d = c; c = b; b = a; a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function expandSha256(w, firstWord = 16) {
  for (let i = firstWord; i < 64; i++) {
    w[i] = (sigma1(w[i - 2]) + w[i - 7] + sigma0(w[i - 15]) + w[i - 16]) >>> 0;
  }
}

function sha256Init(head7) {
  const w = new Uint32Array(64);
  w[14] = ((head7[0] << 16) | (head7[1] << 8) | head7[2]) >>> 0;
  w[15] = ((head7[3] << 24) | (head7[4] << 16) | (head7[5] << 8) | head7[6]) >>> 0;
  for (let i = 16; i < 30; i++) {
    let val = SHA256_SCHEDULE[i - 16];
    if (i - 2 >= 14) {
      val = (val + (i === 16 ? ((sigma1(w[i - 2]) ^ SHA256_S1_ADJ) >>> 0) : sigma1(w[i - 2]))) >>> 0;
    }
    if (i - 7 >= 14) val = (val + w[i - 7]) >>> 0;
    if (i - 15 >= 14) {
      val = (val + (i === 29 ? ((sigma0(w[i - 15]) ^ SHA256_S0_ADJ) >>> 0) : sigma0(w[i - 15]))) >>> 0;
    }
    w[i] = val >>> 0;
  }
  w[30] = (sigma1(w[28]) + w[23] + sigma0(w[15]) + w[14] + SHA256_ADJ - SHA256_K[14]) >>> 0;
  expandSha256(w, 31);
  const working = sha256Rounds(SHA256_STATE, w, 14);
  return working.map((v, idx) => (SHA256_INITIAL[idx] + v) >>> 0);
}

function customSha256Digest(data) {
  const len = 57 + data.length;
  const tail = data.subarray(7);
  const padZeros = ((55 - len) % 64 + 64) % 64;
  const padded = Buffer.alloc(tail.length + 1 + padZeros + 8);
  tail.copy(padded, 0);
  padded[tail.length] = 0x80;
  padded.writeBigUInt64BE(BigInt(len) * 8n, padded.length - 8);

  let state = sha256Init(data.subarray(0, 7));
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = padded.readUInt32BE(off + i * 4);
    expandSha256(w, 16);
    const working = sha256Rounds(state, w, 0);
    state = state.map((v, idx) => (v + working[idx]) >>> 0);
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 8; i++) out.writeUInt32BE(state[i], i * 4);
  return out;
}

function wordsLe4Even(data) {
  const pad = (-data.length % 4 + 4) % 4;
  const buf = pad ? Buffer.concat([data, Buffer.alloc(pad)]) : data;
  const words = [];
  for (let off = 0; off < buf.length; off += 4) words.push(buf.readUInt32LE(off));
  if (words.length % 2 === 1) words.push(0);
  return words;
}

function cs64Digest(data, digest) {
  const keyA = (digest.readUInt32LE(0) | 1) >>> 0;
  const keyB = (digest.readUInt32LE(4) | 1) >>> 0;
  const factors = [Math.imul(keyA, CS64_FACTOR) >>> 0, Math.imul(keyB, CS64_FACTOR) >>> 0];
  const terms = CS64_COEFFS.map(([coeff], idx) => Math.imul(coeff, factors[idx % 2]) >>> 0);
  const offsets = CS64_COEFFS.map(([, off]) => off >>> 0);

  const prefixed = Buffer.concat([Buffer.from([0]), data]);
  const words = wordsLe4Even(prefixed);
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    let term = Math.imul(word, i % 2 === 0 ? keyA : keyB) >>> 0;
    let offset = Math.imul(rol16(word), i % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
    if (i === 0) {
      term = (term + (Math.imul(CS64_ADJ0, factors[0]) >>> 0)) >>> 0;
      offset = (offset + CS64_ADJ1) >>> 0;
    }
    terms.push(term);
    offsets.push(offset);
  }

  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i];
    const y = terms[i + 1];
    let t = rol16((offsets[i] + x) >>> 0);
    let q = Math.imul(t, 0x76f50f34) >>> 0;
    swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xc3efea97) + q) >>> 0)) >>> 0;

    t = rol16((offsets[i + 1] + y) >>> 0);
    q = Math.imul(t, 0x1881ce3c) >>> 0;
    swapLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;

    state = (Math.imul(state, keyA) + x) >>> 0;
    state = Math.imul(rol16(state), 0xcf98b111) >>> 0;
    state = Math.imul(rol16(state), 0x87085b9f) >>> 0;
    state = Math.imul(rol16(state), 0x12ceb96d) >>> 0;
    state = Math.imul(rol16(state), 0x257e1d83) >>> 0;
    acc = (acc + state) >>> 0;

    t = (Math.imul(state, keyB) + y) >>> 0;
    t = Math.imul(rol16(t), 0xa27416f5) >>> 0;
    t = Math.imul(rol16(t), 0xd38396ff) >>> 0;
    state = Math.imul(rol16(Math.imul(rol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }
  const out = Buffer.alloc(8);
  out.writeUInt32LE((swapLast ^ state) >>> 0, 0);
  out.writeUInt32LE((swapAcc ^ acc) >>> 0, 4);
  return out;
}

let clockSkewSec = 0;

export function computeSecMsGec(nowMs = Date.now() + clockSkewSec * 1000) {
  let ticks = Math.floor(nowMs / 1000) + WIN_EPOCH_OFFSET;
  ticks -= ticks % 300;
  const ticks100ns = BigInt(ticks) * 10_000_000n;
  const raw = Buffer.from(`${ticks100ns}${TRUSTED_CLIENT_TOKEN}`, 'ascii');
  const sha = customSha256Digest(raw);
  const cs64 = cs64Digest(raw, sha);
  return `${cs64.toString('hex').toUpperCase()}-${sha.toString('hex').toUpperCase()}`;
}

function escapeXml(str) {
  return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}

function formatRate(speed) {
  const s = Number(speed);
  if (!Number.isFinite(s) || s === 1) return '+0%';
  const pct = Math.max(-50, Math.min(100, Math.round((s - 1) * 100)));
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

let cachedCli = null;
function hasEdgeTtsCli() {
  if (cachedCli !== null) return cachedCli;
  try {
    const r = spawnSync('edge-tts', ['--version'], { encoding: 'utf8', timeout: 2500 });
    cachedCli = r.status === 0;
  } catch {
    cachedCli = false;
  }
  return cachedCli;
}

// ---------- Zero-dependency RFC 6455 TLS WebSocket Client ----------
function encodeClientWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  const mask = crypto.randomBytes(4);
  let header;
  if (len < 126) {
    header = Buffer.alloc(6);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
    mask.copy(header, 2);
  } else if (len < 65536) {
    header = Buffer.alloc(8);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
    mask.copy(header, 4);
  } else {
    header = Buffer.alloc(14);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
    mask.copy(header, 10);
  }
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) masked[i] = payloadBuf[i] ^ mask[i & 3];
  return Buffer.concat([header, masked]);
}

function getProxyUrl() {
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '';
  const trimmed = String(raw).trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  try { return new URL(trimmed); } catch { return null; }
}

function openEdgeTlsSocket(timeoutMs = 10000) {
  const proxy = getProxyUrl();
  if (!proxy) {
    return new Promise((resolve, reject) => {
      const sock = tls.connect({ host: EDGE_HOST, port: 443, servername: EDGE_HOST });
      const timer = setTimeout(() => { sock.destroy(); reject(new Error('连接 Edge-TTS 语音服务超时')); }, timeoutMs);
      sock.once('secureConnect', () => { clearTimeout(timer); resolve(sock); });
      sock.once('error', err => { clearTimeout(timer); reject(err); });
    });
  }
  return new Promise((resolve, reject) => {
    const pPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80);
    const raw = net.connect({ host: proxy.hostname, port: pPort });
    const timer = setTimeout(() => { raw.destroy(); reject(new Error('通过代理连接 Edge-TTS 超时')); }, timeoutMs);
    const cleanup = err => { clearTimeout(timer); raw.destroy(); reject(err); };
    raw.once('error', cleanup);
    raw.once('connect', () => {
      const auth = proxy.username ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password || '')}`).toString('base64')}\r\n` : '';
      raw.write(`CONNECT ${EDGE_HOST}:443 HTTP/1.1\r\nHost: ${EDGE_HOST}:443\r\n${auth}\r\n`);
    });
    let headBuf = '';
    const onData = chunk => {
      headBuf += chunk.toString('latin1');
      const idx = headBuf.indexOf('\r\n\r\n');
      if (idx < 0) return;
      raw.off('data', onData);
      const statusLine = headBuf.slice(0, headBuf.indexOf('\r\n'));
      if (!/\s200\s/.test(statusLine)) {
        cleanup(new Error(`代理拒绝连接 Edge-TTS (${statusLine})`));
        return;
      }
      const tlsSock = tls.connect({ socket: raw, servername: EDGE_HOST });
      tlsSock.once('secureConnect', () => { clearTimeout(timer); resolve(tlsSock); });
      tlsSock.once('error', err => { clearTimeout(timer); reject(err); });
    };
    raw.on('data', onData);
  });
}

async function synthesizeViaEdgeTlsOnce({ text, voice, rate }) {
  const connId = crypto.randomUUID().replace(/-/g, '');
  const reqId = crypto.randomUUID().replace(/-/g, '');
  const muid = crypto.randomBytes(16).toString('hex').toUpperCase();
  const gec = computeSecMsGec();
  const wsPath = `/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}&ConnectionId=${connId}`;
  const wsKey = crypto.randomBytes(16).toString('base64');
  const ts = new Date().toUTCString();

  const sock = await openEdgeTlsSocket(10000);
  return new Promise((resolve, reject) => {
    const audioChunks = [];
    let settled = false;
    let handshakeDone = false;
    let rxBuf = Buffer.alloc(0);
    let fragOpcode = 0;
    let fragParts = [];

    const timer = setTimeout(() => done(new Error('Edge-TTS 合成超时')), 18000);
    const done = (err, buf) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sock.end(); sock.destroy(); } catch {}
      if (err) reject(err);
      else resolve(buf);
    };

    const sendText = msg => {
      if (!settled && !sock.destroyed) sock.write(encodeClientWsFrame(0x1, Buffer.from(msg, 'utf8')));
    };

    const handleFrame = (opcode, payload) => {
      if (opcode === 0x8) {
        const out = Buffer.concat(audioChunks);
        if (out.byteLength) done(null, out);
        else done(new Error('Edge-TTS 连接被关闭'));
        return;
      }
      if (opcode === 0x9) {
        // Ping -> Pong
        if (!settled && !sock.destroyed) sock.write(encodeClientWsFrame(0xA, payload));
        return;
      }
      if (opcode === 0x1) {
        const str = payload.toString('utf8');
        if (str.includes('Path:turn.end')) {
          const out = Buffer.concat(audioChunks);
          if (!out.byteLength) done(new Error('Edge-TTS 未返回音频数据'));
          else done(null, out);
        }
        return;
      }
      if (opcode === 0x2) {
        if (payload.byteLength < 2) return;
        const headerLen = payload.readUInt16BE(0);
        const bodyStart = 2 + headerLen;
        if (bodyStart < payload.byteLength) {
          const header = payload.subarray(2, bodyStart).toString('utf8');
          if (header.includes('Path:audio')) audioChunks.push(payload.subarray(bodyStart));
        }
      }
    };

    const drainFrames = () => {
      while (rxBuf.length >= 2 && !settled) {
        const b0 = rxBuf[0];
        const b1 = rxBuf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (rxBuf.length < 4) return;
          len = rxBuf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (rxBuf.length < 10) return;
          const bigLen = rxBuf.readBigUInt64BE(2);
          if (bigLen > 32_000_000n) { done(new Error('Edge-TTS 数据帧异常')); return; }
          len = Number(bigLen);
          offset = 10;
        }
        const maskOffset = offset;
        if (masked) offset += 4;
        if (rxBuf.length < offset + len) return;
        const payload = Buffer.from(rxBuf.subarray(offset, offset + len));
        if (masked) {
          for (let i = 0; i < payload.length; i++) payload[i] ^= rxBuf[maskOffset + (i & 3)];
        }
        rxBuf = rxBuf.subarray(offset + len);

        if (opcode >= 0x8) {
          handleFrame(opcode, payload);
        } else if (opcode === 0x0) {
          fragParts.push(payload);
          if (fin) {
            const full = Buffer.concat(fragParts);
            const op = fragOpcode;
            fragParts = [];
            fragOpcode = 0;
            handleFrame(op, full);
          }
        } else if (!fin) {
          fragOpcode = opcode;
          fragParts = [payload];
        } else {
          handleFrame(opcode, payload);
        }
      }
    };

    sock.on('data', chunk => {
      if (settled) return;
      rxBuf = rxBuf.length ? Buffer.concat([rxBuf, chunk]) : chunk;
      if (!handshakeDone) {
        const sep = rxBuf.indexOf('\r\n\r\n');
        if (sep < 0) {
          if (rxBuf.length > 16384) done(new Error('Edge-TTS 握手响应异常'));
          return;
        }
        const headText = rxBuf.subarray(0, sep).toString('latin1');
        rxBuf = rxBuf.subarray(sep + 4);
        const lines = headText.split('\r\n');
        const statusMatch = (lines[0] || '').match(/^HTTP\/\d\.\d\s+(\d+)/i);
        const status = statusMatch ? Number(statusMatch[1]) : 0;
        if (status !== 101) {
          const dateHeader = lines.find(l => /^date:/i.test(l))?.slice(5).trim() || '';
          const err = new Error(`Edge-TTS 握手被拒绝 (HTTP ${status || 'unknown'})`);
          err.status = status;
          err.serverDate = dateHeader;
          done(err);
          return;
        }
        handshakeDone = true;
        sendText(
          `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
          JSON.stringify({ context: { synthesis: { audio: { metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' }, outputFormat: 'audio-24khz-48kbitrate-mono-mp3' } } } }),
        );
        const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'><voice name='${escapeXml(voice)}'><prosody pitch='+0Hz' rate='${escapeXml(rate)}' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;
        sendText(`X-RequestId:${reqId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}\r\nPath:ssml\r\n\r\n${ssml}`);
      }
      if (rxBuf.length) drainFrames();
    });

    sock.on('error', err => done(new Error(`无法连接 Edge-TTS 语音服务（${err.code || err.message}）`)));
    sock.on('close', () => {
      if (!settled) {
        const out = Buffer.concat(audioChunks);
        if (out.byteLength) done(null, out);
        else done(new Error('Edge-TTS 连接被关闭，请检查网络或稍后重试'));
      }
    });

    const req = [
      `GET ${wsPath} HTTP/1.1`,
      `Host: ${EDGE_HOST}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${wsKey}`,
      'Sec-WebSocket-Version: 13',
      `Origin: ${EDGE_ORIGIN}`,
      `User-Agent: ${EDGE_UA}`,
      'Pragma: no-cache',
      'Cache-Control: no-cache',
      'Accept-Encoding: gzip, deflate, br',
      'Accept-Language: en-US,en;q=0.9',
      `Cookie: muid=${muid};`,
      '', '',
    ].join('\r\n');
    sock.write(req);
  });
}

async function synthesizeViaWebSocket({ text, voice, rate }) {
  try {
    return await synthesizeViaEdgeTlsOnce({ text, voice, rate });
  } catch (err) {
    // Auto-adjust clock skew once using server Date header when Microsoft returns HTTP 403
    if (err?.status === 403 && err.serverDate) {
      const serverMs = Date.parse(err.serverDate);
      if (Number.isFinite(serverMs)) {
        clockSkewSec = (serverMs - Date.now()) / 1000;
        return await synthesizeViaEdgeTlsOnce({ text, voice, rate });
      }
    }
    throw err;
  }
}

async function synthesizeViaCli({ text, voice, rate }) {
  const tmpFile = path.join(os.tmpdir(), `stip-edge-${crypto.randomUUID()}.mp3`);
  try {
    await execFileAsync('edge-tts', ['--voice', voice, '--rate', rate, '--text', text, '--write-media', tmpFile], { timeout: 20000 });
    return await fsp.readFile(tmpFile);
  } finally {
    if (fs.existsSync(tmpFile)) await fsp.unlink(tmpFile).catch(() => {});
  }
}

export async function registerTtsModule(router, ctx) {
  const synth = ctx.edgeTtsSynth || (async ({ text, voice, speed }) => {
    const rate = formatRate(speed);
    try {
      return await synthesizeViaWebSocket({ text, voice, rate });
    } catch (wsErr) {
      if (hasEdgeTtsCli()) {
        return synthesizeViaCli({ text, voice, rate });
      }
      throw createHttpError(502, wsErr.message || 'Edge-TTS 合成失败');
    }
  });

  router.get('/voices', ({ json }) => {
    json({ ok: true, provider: 'edge-tts', cliAvailable: hasEdgeTtsCli(), voices: EDGE_VOICES });
  });

  // OpenAI-compatible TTS endpoint: plugs directly into ST-iPhonie's Custom Voice Engine!
  async function handleSpeak({ readJson, res }) {
    const body = await readJson();
    const text = String(body?.input ?? body?.text ?? '').trim().slice(0, 3000);
    if (!text) throw createHttpError(400, '请提供要朗读的文本');
    const voice = String(body?.voice || 'zh-CN-XiaoxiaoNeural').trim();
    if (!/^[a-zA-Z0-9-]{4,64}$/.test(voice)) throw createHttpError(400, '音色名称无效');
    const mp3 = await synth({ text, voice, speed: body?.speed ?? 1 });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Length', String(mp3.byteLength));
    res.setHeader('Cache-Control', 'no-store');
    res.end(mp3);
  }

  router.post('/speak', handleSpeak);
  router.post('/v1/audio/speech', handleSpeak);

  return {
    id: 'tts',
    name: '免费伴侣语音 (Edge-TTS)',
    version: '1.1.0',
    mountPath: 'tts',
    capabilities: ['tts', 'tts.edge'],
  };
}
