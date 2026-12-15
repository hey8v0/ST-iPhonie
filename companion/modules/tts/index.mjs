// Optional free Edge-TTS module (OpenAI-compatible /tts/v1/audio/speech + /tts/voices).
// Dual strategy:
//   1. Native Node 22+ WebSocket client with Sec-MS-GEC trusted client token (zero dependencies).
//   2. Automatic fallback to local `edge-tts` CLI if installed in PATH (e.g. `pip install edge-tts`).
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHttpError } from '../../lib/router.mjs';

const execFileAsync = promisify(execFile);
const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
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

export function computeSecMsGec(nowMs = Date.now()) {
  let ticks = Math.floor(nowMs / 1000) + WIN_EPOCH_OFFSET;
  ticks -= ticks % 300;
  const ticks100ns = BigInt(ticks) * 10_000_000n;
  const raw = `${ticks100ns}${TRUSTED_CLIENT_TOKEN}`;
  return crypto.createHash('sha256').update(raw, 'ascii').digest('hex').toUpperCase();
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

async function synthesizeViaWebSocket({ text, voice, rate, WebSocketClass = globalThis.WebSocket }) {
  if (typeof WebSocketClass !== 'function') {
    throw new Error('当前 Node 版本未提供内置 WebSocket，可安装 edge-tts CLI 兜底');
  }
  const connId = crypto.randomUUID().replace(/-/g, '');
  const gec = computeSecMsGec();
  const wsUrl = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=1-130.0.2849.68&ConnectionId=${connId}`;
  const reqId = crypto.randomUUID().replace(/-/g, '');
  const ts = new Date().toUTCString();

  return new Promise((resolve, reject) => {
    const chunks = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; try { ws.close(); } catch {} reject(new Error('Edge-TTS 合成超时')); }
    }, 18000);
    const done = (err, buf) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (err) reject(err);
      else resolve(buf);
    };

    const ws = new WebSocketClass(wsUrl);
    ws.binaryType = 'arraybuffer';
    ws.addEventListener('open', () => {
      ws.send(
        `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
        JSON.stringify({ context: { synthesis: { audio: { metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' }, outputFormat: 'audio-24khz-48kbitrate-mono-mp3' } } } }),
      );
      const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'><voice name='${escapeXml(voice)}'><prosody pitch='+0Hz' rate='${escapeXml(rate)}' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;
      ws.send(`X-RequestId:${reqId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}\r\nPath:ssml\r\n\r\n${ssml}`);
    });
    ws.addEventListener('message', ev => {
      if (typeof ev.data === 'string') {
        if (ev.data.includes('Path:turn.end')) {
          const out = Buffer.concat(chunks);
          if (!out.byteLength) done(new Error('Edge-TTS 未返回音频数据'));
          else done(null, out);
        }
        return;
      }
      const buf = Buffer.from(ev.data);
      if (buf.byteLength < 2) return;
      const headerLen = buf.readUInt16BE(0);
      const bodyStart = 2 + headerLen;
      if (bodyStart < buf.byteLength) {
        const header = buf.subarray(2, bodyStart).toString('utf8');
        if (header.includes('Path:audio')) chunks.push(buf.subarray(bodyStart));
      }
    });
    ws.addEventListener('error', () => done(new Error('无法连接 Edge-TTS 语音服务')));
    ws.addEventListener('close', () => {
      if (!settled) {
        const out = Buffer.concat(chunks);
        if (out.byteLength) done(null, out);
        else done(new Error('Edge-TTS 连接被关闭（可能接口令牌已更新，可尝试安装 edge-tts CLI 或更新伴侣后端）'));
      }
    });
  });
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
    version: '1.0.0',
    mountPath: 'tts',
    capabilities: ['tts', 'tts.edge'],
  };
}
