// Optional local ffmpeg detector & zero-reencode DASH 1080P muxer (MP4 fragmented stream).
// If ffmpeg is not installed, companion gracefully falls back to standard MP4 720P without error.
import { spawn, spawnSync } from 'node:child_process';
import { createHttpError } from '../../lib/router.mjs';
import { assertPublicUrl, DEFAULT_UA } from '../../lib/http.mjs';
import { BILI_MEDIA_HOSTS } from './stream.mjs';

let cachedFfmpeg = null;

export function detectFfmpeg() {
  if (cachedFfmpeg !== null) return cachedFfmpeg;
  try {
    const res = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8', timeout: 3000 });
    cachedFfmpeg = res.status === 0;
  } catch {
    cachedFfmpeg = false;
  }
  return cachedFfmpeg;
}

/**
 * Muxes separate Bilibili DASH video + audio URLs into a single fragmented MP4 stream with `-c copy` (near-zero CPU).
 */
export async function streamMuxedDash({ req, res, videoUrl, audioUrl }) {
  if (!detectFfmpeg()) {
    throw createHttpError(503, '本机未检测到 ffmpeg，无法混流 1080P DASH，已自动支持 720P 直播与纯音听');
  }
  const vUrl = assertPublicUrl(videoUrl, { allowHosts: BILI_MEDIA_HOSTS });
  const aUrl = assertPublicUrl(audioUrl, { allowHosts: BILI_MEDIA_HOSTS });
  const headerStr = `Referer: https://www.bilibili.com/\r\nUser-Agent: ${DEFAULT_UA}\r\n`;

  const args = [
    '-hide_banner', '-loglevel', 'error',
    '-headers', headerStr, '-i', vUrl.href,
    '-headers', headerStr, '-i', aUrl.href,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c', 'copy',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    '-f', 'mp4', 'pipe:1',
  ];

  const child = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  res.statusCode = 200;
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Cache-Control', 'no-store');

  const stop = () => {
    try { child.kill('SIGKILL'); } catch {}
  };
  req.on?.('close', stop);

  await new Promise(resolve => {
    child.stdout.pipe(res);
    child.on('error', () => { if (!res.writableEnded) res.end(); resolve(); });
    child.on('close', () => { req.off?.('close', stop); if (!res.writableEnded) res.end(); resolve(); });
  });
}
