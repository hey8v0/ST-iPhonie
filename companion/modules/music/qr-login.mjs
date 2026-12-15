// Zero-dependency QR login flows for NetEase Cloud Music and QQ Music.
// Keeps short-lived pending QR sessions in memory and persists final cookies into ctx.cookies.
import { createHttpError } from '../../lib/router.mjs';
import { DEFAULT_UA, extractSetCookies, fetchJson, fetchWithTimeout } from '../../lib/http.mjs';

const SESSION_TTL_MS = 5 * 60 * 1000;
const QQ_APPID = '716027609';
const QQ_DAID = '383';
const QQ_3RD_AID = '100497308';
const QQ_U1 = 'https://graph.qq.com/oauth2.0/login_jump';

function hash33(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h += (h << 5) + str.charCodeAt(i);
  }
  return 2147483647 & h;
}

function getGtk(skey) {
  let h = 5381;
  for (let i = 0; i < skey.length; i++) {
    h += (h << 5) + skey.charCodeAt(i);
  }
  return h & 0x7fffffff;
}

function parsePtuiCB(text) {
  const m = /ptuiCB\(([\s\S]*)\)/.exec(String(text || ''));
  if (!m) return [];
  const out = [];
  const re = /'((?:\\'|[^'])*)'/g;
  let item;
  while ((item = re.exec(m[1])) !== null) {
    out.push(item[1].replace(/\\'/g, "'"));
  }
  return out;
}

function cookiePairMap(list) {
  const map = new Map();
  for (const raw of list || []) {
    const first = String(raw || '').split(';')[0];
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const k = first.slice(0, eq).trim();
    const v = first.slice(eq + 1).trim();
    if (k && v) map.set(k, v);
  }
  return map;
}

function serializeCookieMap(map) {
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

export function createMusicQrLogin({ cookies, fetcher = globalThis.fetch }) {
  const qqSessions = new Map();

  function pruneSessions() {
    const now = Date.now();
    for (const [k, v] of qqSessions.entries()) {
      if (now - v.createdAt > SESSION_TTL_MS) qqSessions.delete(k);
    }
  }

  // ---------- NetEase Cloud Music ----------
  const NE_HEADERS = {
    Referer: 'https://music.163.com/',
    Origin: 'https://music.163.com',
    'User-Agent': DEFAULT_UA,
    Cookie: 'os=pc; appver=3.0.18',
  };

  async function generateNeteaseQr() {
    const { json } = await fetchJson(
      `https://music.163.com/api/login/qrcode/unikey?type=1&_t=${Date.now()}`,
      { headers: NE_HEADERS },
      10000,
      fetcher,
    );
    const key = String(json?.unikey || '').trim();
    if (Number(json?.code) !== 200 || !key) {
      throw createHttpError(502, '申请网易云登录二维码失败');
    }
    return {
      key,
      url: `https://music.163.com/login?codekey=${encodeURIComponent(key)}`,
      expires_at: Date.now() + 180000,
    };
  }

  async function pollNeteaseQr(key) {
    const cleanKey = String(key || '').trim();
    if (!cleanKey) throw createHttpError(400, '缺少扫码 key');
    const { res, json } = await fetchJson(
      `https://music.163.com/api/login/qrcode/client/login?key=${encodeURIComponent(cleanKey)}&type=1&_t=${Date.now()}`,
      { headers: NE_HEADERS },
      10000,
      fetcher,
    );
    const code = Number(json?.code);
    if (code === 800) return { status: 'expired', message: '二维码已过期，请刷新重试' };
    if (code === 801) return { status: 'waiting', message: '等待使用网易云音乐 App 扫码' };
    if (code === 802) return { status: 'scanned', message: '已扫码，请在网易云音乐 App 点击确认登录' };
    if (code === 803) {
      const setCookies = extractSetCookies(res.headers);
      const map = cookiePairMap(setCookies);
      if (typeof json?.cookie === 'string' && json.cookie.trim()) {
        for (const seg of json.cookie.split(/;\s*/)) {
          const eq = seg.indexOf('=');
          if (eq <= 0) continue;
          const k = seg.slice(0, eq).trim();
          const v = seg.slice(eq + 1).trim();
          if (k && v && !/^(?:path|domain|expires|max-age|samesite|httponly|secure)$/i.test(k)) map.set(k, v);
        }
      }
      const merged = serializeCookieMap(map);
      if (merged) await cookies.set('netease', merged);
      return { status: 'success', message: '网易云登录成功' };
    }
    return { status: 'failed', message: String(json?.message || `网易云扫码异常（${code}）`) };
  }

  // ---------- QQ Music (QQ App QR via ptlogin2 + QQConnectLogin) ----------
  async function generateQqQr() {
    pruneSessions();
    const url = `https://ssl.ptlogin2.qq.com/ptqrshow?appid=${QQ_APPID}&e=2&l=M&s=3&d=72&v=4&t=${Math.random()}&daid=${QQ_DAID}&pt_3rd_aid=${QQ_3RD_AID}`;
    const res = await fetchWithTimeout(
      url,
      { headers: { Referer: 'https://xui.ptlogin2.qq.com/', 'User-Agent': DEFAULT_UA } },
      10000,
      fetcher,
    );
    if (!res.ok) throw createHttpError(502, `申请 QQ 音乐登录二维码失败（HTTP ${res.status}）`);
    const setCookies = extractSetCookies(res.headers);
    const qrsig = cookiePairMap(setCookies).get('qrsig') || '';
    if (!qrsig) throw createHttpError(502, 'QQ 登录服务未返回 qrsig，请稍后再试');
    const buf = Buffer.from(await res.arrayBuffer());
    const key = `qq_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    qqSessions.set(key, { qrsig, createdAt: Date.now() });
    return {
      key,
      image_url: `data:image/png;base64,${buf.toString('base64')}`,
      expires_at: Date.now() + 180000,
    };
  }

  async function finalizeQqLogin(checkSigUrl, initialCookies) {
    const jar = new Map(initialCookies);
    const mergeHeaders = headers => {
      for (const [k, v] of cookiePairMap(extractSetCookies(headers)).entries()) jar.set(k, v);
    };

    // Step 1: Exchange ptlogin check_sig URL for p_skey / uin / skey
    const sigRes = await fetchWithTimeout(
      checkSigUrl,
      {
        headers: { Referer: 'https://xui.ptlogin2.qq.com/', 'User-Agent': DEFAULT_UA, Cookie: serializeCookieMap(jar) },
        redirect: 'manual',
      },
      10000,
      fetcher,
    );
    mergeHeaders(sigRes.headers);

    const pSkey = jar.get('p_skey') || jar.get('skey') || '';
    if (pSkey) {
      try {
        // Step 2: OAuth authorize to obtain QQ Music authorization code
        const gTk = getGtk(pSkey);
        const form = new URLSearchParams({
          response_type: 'code',
          client_id: QQ_3RD_AID,
          redirect_uri: 'https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https://y.qq.com/',
          scope: 'get_user_info,get_app_friends',
          state: 'state',
          switch: '',
          from_ptlogin: '1',
          src: '1',
          update_auth: '1',
          openapi: '1010_1030',
          g_tk: String(gTk),
          auth_time: String(Date.now()),
          ui: '60187259-2507-4D63-A86D-609E64C76565',
        });
        const authRes = await fetchWithTimeout(
          'https://graph.qq.com/oauth2.0/authorize',
          {
            method: 'POST',
            headers: {
              Referer: 'https://graph.qq.com/',
              Origin: 'https://graph.qq.com',
              'Content-Type': 'application/x-www-form-urlencoded',
              'User-Agent': DEFAULT_UA,
              Cookie: serializeCookieMap(jar),
            },
            body: form.toString(),
            redirect: 'manual',
          },
          10000,
          fetcher,
        );
        mergeHeaders(authRes.headers);
        const loc = authRes.headers.get('location') || '';
        const codeMatch = /[?&]code=([^&#]+)/.exec(loc);
        if (codeMatch?.[1]) {
          // Step 3: Exchange OAuth code for QQ Music musicid + musickey (qm_keyst)
          const { res: mRes, json: mJson } = await fetchJson(
            'https://u.y.qq.com/cgi-bin/musicu.fcg',
            {
              method: 'POST',
              headers: {
                Referer: 'https://y.qq.com/',
                Origin: 'https://y.qq.com',
                'Content-Type': 'application/json',
                'User-Agent': DEFAULT_UA,
                Cookie: serializeCookieMap(jar),
              },
              body: JSON.stringify({
                comm: { g_tk: 5381, platform: 'yqq', ct: 24, cv: 0 },
                req: {
                  module: 'QQConnectLogin.LoginServer',
                  method: 'QQLogin',
                  param: { code: decodeURIComponent(codeMatch[1]) },
                },
              }),
            },
            10000,
            fetcher,
          );
          mergeHeaders(mRes.headers);
          const data = mJson?.req?.data || {};
          if (data.musicid) jar.set('uin', String(data.musicid));
          if (data.musickey) {
            jar.set('qm_keyst', String(data.musickey));
            jar.set('qqmusic_key', String(data.musickey));
          }
          if (data.str_musicid) jar.set('uin', String(data.str_musicid));
          if (data.euin) jar.set('euin', String(data.euin));
          if (data.encryptUin) jar.set('euin', String(data.encryptUin));
        }
      } catch {
        // Keep base QQ session cookies if OAuth exchange encounters network hiccup
      }
    }

    const finalCookie = serializeCookieMap(jar);
    if (finalCookie) await cookies.set('qq', finalCookie);
  }

  async function pollQqQr(key) {
    pruneSessions();
    const sess = qqSessions.get(String(key || '').trim());
    if (!sess) return { status: 'expired', message: '二维码已过期，请刷新重试' };
    const tok = hash33(sess.qrsig);
    const pollUrl = `https://ssl.ptlogin2.qq.com/ptqrlogin?u1=${encodeURIComponent(QQ_U1)}&ptqrtoken=${tok}&ptredirect=0&h=1&t=1&g=1&from_ui=1&ptlang=2052&action=0-0-${Date.now()}&js_ver=23111510&js_type=1&login_sig=&pt_uistyle=40&aid=${QQ_APPID}&daid=${QQ_DAID}&pt_3rd_aid=${QQ_3RD_AID}&`;
    const res = await fetchWithTimeout(
      pollUrl,
      {
        headers: {
          Referer: 'https://xui.ptlogin2.qq.com/',
          'User-Agent': DEFAULT_UA,
          Cookie: `qrsig=${sess.qrsig}`,
        },
      },
      10000,
      fetcher,
    );
    const text = await res.text();
    const parts = parsePtuiCB(text);
    const code = parts[0];
    if (code === '66') return { status: 'waiting', message: '等待使用手机 QQ 扫码' };
    if (code === '67') return { status: 'scanned', message: '已扫码，请在手机 QQ 点击确认登录' };
    if (code === '65') {
      qqSessions.delete(key);
      return { status: 'expired', message: '二维码已过期，请重新扫码' };
    }
    if (code === '0') {
      qqSessions.delete(key);
      const checkSigUrl = parts[2] || '';
      const initial = cookiePairMap(extractSetCookies(res.headers));
      if (checkSigUrl) await finalizeQqLogin(checkSigUrl, initial);
      return { status: 'success', message: 'QQ 音乐登录成功' };
    }
    return { status: 'failed', message: parts[4] || 'QQ 扫码失败，请重试' };
  }

  return {
    sources: ['netease', 'qq'],
    async generate(way) {
      if (way === 'netease') return generateNeteaseQr();
      if (way === 'qq') return generateQqQr();
      throw createHttpError(400, `${way} 暂不支持扫码登录，请使用 Cookie 登录`);
    },
    async poll(way, key) {
      if (way === 'netease') return pollNeteaseQr(key);
      if (way === 'qq') return pollQqQr(key);
      throw createHttpError(400, `${way} 不支持轮询扫码`);
    },
    clear() {
      qqSessions.clear();
    },
  };
}
