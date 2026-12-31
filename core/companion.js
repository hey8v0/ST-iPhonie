// Pure helper module for ST-iPhonie Companion backend connection, capability checks, Bilibili helpers & watching prompt.
// Zero DOM dependencies.

export const COMPANION_ID = 'st-iphonie-companion';
export const COMPANION_DEFAULT_PATH = '/api/plugins/st-iphonie-companion';
export const COMPANION_REPO = 'https://github.com/hey8v0/ST-iPhonie-companion';
export const COMPANION_MUSIC_SOURCE_ID = 'companion-music';
export const COMPANION_MUSIC_PLATFORMS = Object.freeze(['netease', 'qq', 'kuwo', 'migu', 'bilibili', 'fivesing', 'jamendo']);

export function defaultCompanion() {
  return {
    url: '', // '' = SillyTavern server plugin at /api/plugins/st-iphonie-companion; or custom standalone http(s)://...
    biliDanmaku: true,
    biliAutoNext: true,
    biliAudioOnly: false,
    biliChatTogether: false,
  };
}

export function cleanCompanionUrl(raw) {
  const s = String(raw || '').trim().replace(/[#?].*$/, '').replace(/\/+$/, '');
  if (!s) return '';
  if (/^\/(?!\/)[^\s]+$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return '';
    return u.href.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function normalizeCompanion(value) {
  const base = defaultCompanion();
  if (!value || typeof value !== 'object') return base;
  return {
    url: cleanCompanionUrl(value.url),
    biliDanmaku: value.biliDanmaku !== false,
    biliAutoNext: value.biliAutoNext !== false,
    biliAudioOnly: value.biliAudioOnly === true,
    biliChatTogether: value.biliChatTogether === true,
  };
}

export function companionBase(cfg) {
  const custom = cleanCompanionUrl(cfg?.url ?? cfg);
  return custom || COMPANION_DEFAULT_PATH;
}

export function isSameOriginCompanion(cfg) {
  return companionBase(cfg).startsWith('/');
}

export function companionEndpoint(cfg, routePath = '', params = null) {
  const base = companionBase(cfg);
  const clean = '/' + String(routePath || '').replace(/^\/+/, '');
  let url = base + (clean === '/' ? '' : clean);
  if (params && typeof params === 'object') {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      qs.set(k, String(v));
    }
    const str = qs.toString();
    if (str) url += (url.includes('?') ? '&' : '?') + str;
  }
  return url;
}

export function companionMusicBase(cfg) {
  return companionEndpoint(cfg, '/music');
}

export function companionBiliImage(cfg, rawUrl, auth = null) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  return companionEndpoint(cfg, '/bilibili/image', {
    url: clean,
    ...(auth?.ticket ? { ticket: auth.ticket } : auth?.token ? { token: auth.token } : {}),
  });
}

export function companionBiliStream(cfg, { bvid = '', aid = 0, cid = 0, mode = 'video', qn = 64, ticket = '', token = '' } = {}) {
  const norm = mode === 'audio' ? 'audio' : mode === 'audio_mp4' ? 'audio_mp4' : mode === 'hd' ? 'hd' : 'video';
  return companionEndpoint(cfg, '/bilibili/stream', {
    ...(bvid ? { bvid } : {}),
    ...(aid ? { aid } : {}),
    ...(cid ? { cid } : {}),
    mode: norm,
    qn,
    ...(ticket ? { ticket } : token ? { token } : {}),
  });
}

export function companionBiliLiveStream(cfg, rawUrl, auth = null) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  return companionEndpoint(cfg, '/bilibili/live/stream', {
    url: clean,
    ...(auth?.ticket ? { ticket: auth.ticket } : auth?.token ? { token: auth.token } : {}),
  });
}

export function extractBiliTarget(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const bare = /^(BV[0-9A-Za-z]{10,12})$/.exec(text);
  if (bare) return { bvid: bare[1], query: bare[1] };
  const inUrl = /(?:bilibili\.com\/video\/|b23\.tv\/)([^\s/?#]+)/i.exec(text);
  if (inUrl) {
    const bv = /(BV[0-9A-Za-z]{10,12})/.exec(text);
    const av = /\bav(\d{3,15})\b/i.exec(text);
    if (bv) return { bvid: bv[1], query: bv[1] };
    if (av) return { aid: Number(av[1]), query: `av${av[1]}` };
    return { url: text, query: text };
  }
  if (/^https?:\/\/(?:www\.|m\.)?bilibili\.com\/?(?:[?#].*)?$/i.test(text)) {
    return { home: true };
  }
  return null;
}

export function formatPlayCount(n) {
  const num = Number(n) || 0;
  if (num >= 100000000) return (num / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
  if (num >= 10000) return (num / 10000).toFixed(1).replace(/\.0$/, '') + '万';
  return String(num);
}

export function formatDurationSec(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

/** Builds a lightweight, read-only prompt note for 「边聊边听」 when the user watches/listens to a Bilibili video while RPing. */
export function biliWatchingPrompt(state) {
  if (!state?.open || !state?.chatTogether || !state?.video?.title) return '';
  const v = state.video;
  const modeLabel = state.audioOnly ? '正在听（仅音频模式）' : (state.playing ? '正在看' : '刚暂停了');
  const partLabel = Array.isArray(v.pages) && v.pages.length > 1 && v.pages[state.pageIndex || 0]
    ? ` · 分P：P${(state.pageIndex || 0) + 1} ${v.pages[state.pageIndex || 0].part}`
    : '';
  const desc = String(v.desc || '').replace(/\s+/g, ' ').trim().slice(0, 180);
  const timeInfo = Number(state.duration) > 0
    ? `（进度 ${formatDurationSec(state.currentTime || 0)} / ${formatDurationSec(state.duration)}）`
    : '';
  return [
    `【正在一起看/听的 B 站视频（仅在自然提到或用户聊起时参考，不要假装看到了未描述的画面细节）】`,
    `状态：用户${modeLabel}《${v.title}》${partLabel}${timeInfo}`,
    v.author ? `UP主：${v.author}` : '',
    desc ? `简介：${desc}` : '',
  ].filter(Boolean).join('\n');
}

export const TERMUX_INSTALL_CMD = `git clone ${COMPANION_REPO} plugins/${COMPANION_ID}`;
export const TERMUX_SCRIPT_CMD = `bash plugins/${COMPANION_ID}/install-termux.sh`;
