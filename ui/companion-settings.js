// Companion backend settings & install/update sheet (ST-iPhonie-companion).
// Uses ST-iPhonie's native dialog, group, field, btn, copyText, and icons.
import { btn, copyText, esc, field, groupTitle, input } from './common.js';
import { icon } from './icons.js';
import { COMPANION_ID, COMPANION_MUSIC_SOURCE_ID, COMPANION_REPO, TERMUX_INSTALL_CMD, TERMUX_SCRIPT_CMD } from '../core/companion.js';

const CAP_LABELS = Object.freeze({
  bilibili: '哔哩哔哩（含番剧/直播）',
  music: '7 平台聚合音乐',
  proxy: '防盗链与后端搜索',
  storage: '硬盘存储与语音缓存',
  tts: '免费 Edge-TTS',
  vector: '长篇向量硬盘索引',
  books: '书架在线/OPDS 书库',
  hooks: '扩展底座',
});

export function companionNote(state, health) {
  if (health?.connected) {
    return health.version ? `已连接 · v${health.version}` : '已连接';
  }
  if (state?.companion?.url) return '自定义地址 · 点此检测';
  return '未连接 · 点此安装或检测';
}

export function openCompanionSheet(ctx, { onChanged = () => {}, over = false } = {}) {
  const { api } = ctx;
  const d = ctx.dialog('伴侣后端', '', { over });
  let health = null;
  let storageStats = null;
  let busy = '';

  const musicEnabled = () => {
    const src = (api.getState().music?.sources || []).find(s => s.id === COMPANION_MUSIC_SOURCE_ID);
    return Boolean(src && src.enabled);
  };

  function paint() {
    if (!d.live) return;
    const s = api.getState();
    const cfg = s.companion || { url: '' };
    const connected = Boolean(health?.connected);
    const hasMusic = Boolean(health?.capabilities?.includes('music'));
    const hasUpdate = Boolean(health?.update?.bundledNewer || health?.update?.installMode === 'git');
    const modChips = [
      ...(health?.modules || []).map(m => `<span class="plate">${esc(CAP_LABELS[m.id] || m.name)}</span>`),
      ...(health?.capabilities?.includes('ffmpeg') ? ['<span class="plate">ffmpeg 1080P 混流</span>'] : []),
    ].join(' ');

    const statusCard = connected
      ? `<div class="group pad">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
            <strong>${icon('check')} 已连接 · v${esc(health.version)}</strong>
            <span class="plate">${health.update?.installMode === 'git' ? 'Git 安装（可一键拉取）' : '文件夹安装'}</span>
          </div>
          ${modChips ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">${modChips}</div>` : ''}
          ${health.update?.bundledNewer ? `<p class="hint" style="margin:8px 0 0">检测到本机扩展带有更新版伴侣后端 v${esc(health.update.bundledVersion)}，点下方「一键更新后端」即可原地升级。</p>` : ''}
          <div class="actions" style="margin-top:10px;justify-content:flex-start;flex-wrap:wrap">
            ${btn('comp-probe', icon('refresh') + '重新检测', 'secondary small', busy ? 'disabled' : '')}
            ${btn('comp-update', icon('download') + (busy === 'update' ? '正在更新…' : '一键更新后端'), hasUpdate ? 'primary small' : 'secondary small', busy ? 'disabled' : '')}
            ${btn('comp-reload', busy === 'reload' ? '正在重载…' : '热重载模块', 'secondary small', busy ? 'disabled' : '')}
          </div>
        </div>`
      : `<div class="group pad">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <strong>${health ? '未连接到伴侣后端' : '正在检测伴侣后端…'}</strong>
            ${btn('comp-probe', icon('refresh') + '检测连接', 'secondary small', busy ? 'disabled' : '')}
          </div>
          ${health?.error ? `<p class="hint" style="margin:8px 0 0">${esc(health.error)}</p>` : '<p class="hint" style="margin:8px 0 0">伴侣后端是完全可选的：装好后自动解锁浏览器 B 站登录看视频、收藏夹、仅音频模式、多平台音乐音源与防盗链代理。</p>'}
        </div>`;

    const musicCard = connected && hasMusic
      ? groupTitle('多平台聚合音源') + `<div class="group pad">
          <p class="hint" style="margin:0 0 8px">内置 B 站、网易云、QQ 音乐、酷我、咪咕、5sing、Jamendo 多平台搜歌与 VIP 自动换源，直接接入音乐 App（无需另装 Go Music）。</p>
          <div class="actions" style="justify-content:flex-start">
            ${musicEnabled()
              ? btn('comp-music-off', '已接入音乐 App（点此停用）', 'secondary small')
              : btn('comp-music-on', icon('music') + '一键接入音乐 App', 'primary small')}
          </div>
        </div>`
      : '';

    const installGuide = groupTitle('安装方法（二选一，零 npm 依赖）') + `<div class="group pad">
      <p class="hint" style="margin:0 0 8px"><strong>方式 A：Termux / 电脑命令行（推荐，后续可一键更新）</strong><br>进入 SillyTavern 根目录执行：</p>
      <pre style="margin:0 0 6px;padding:8px 10px;border-radius:10px;background:var(--card2);font-size:12px;overflow-x:auto;white-space:pre-wrap;word-break:break-all">${esc(TERMUX_INSTALL_CMD)}</pre>
      <div class="actions" style="justify-content:flex-start;margin-bottom:10px">
        ${btn('comp-copy-git', icon('copy') + '复制下载命令', 'secondary small')}
        ${btn('comp-copy-sh', icon('copy') + '复制自动配置脚本命令', 'secondary small')}
      </div>
      <p class="hint" style="margin:0 0 8px"><strong>方式 B：直接移动文件夹（不敲命令）</strong><br>把 ST-iPhonie 扩展目录里的 <code>companion</code> 文件夹复制为 <code>SillyTavern/plugins/${esc(COMPANION_ID)}</code>，或在 GitHub 下载仓库解压放入。</p>
      <p class="hint" style="margin:0"><strong>最后一步：</strong>打开酒馆根目录 <code>config.yaml</code>，把 <code>enableServerPlugins</code> 改为 <code>true</code>，完全重启酒馆即可。</p>
    </div>`;

    const hasToken = Boolean(api.keyStatus?.('companion'));
    const tokenHint = hasToken ? (api.keyHint?.('companion') || '已保存') : '';
    const customSection = `<details class="tool-fold" style="margin-top:10px"${(cfg.url || hasToken || health?.authRequired) ? ' open' : ''}>
      <summary>高级：独立后端地址（云酒馆 / 无法改 plugins 目录时用）</summary>
      <div class="group pad" style="margin-top:6px">
        ${field('独立服务地址（留空默认连本酒馆服务端插件）', input('comp-url', cfg.url || '', 'url', 'placeholder="例如 http://127.0.0.1:3789" autocomplete="off"'))}
        <p class="hint" style="margin:4px 0 8px">在 Termux 或电脑里运行 <code>node standalone.mjs 3789</code> 后可在此填入地址；日常用酒馆 plugins 模式请留空。</p>
        ${field(
          hasToken ? `独立访问令牌（末尾 ${tokenHint}）` : '独立访问令牌（可选）',
          `<div class="music-selfhost">${input('comp-token', '', 'password', 'placeholder="监听 0.0.0.0 或开启 COMPANION_TOKEN 时填写" autocomplete="off"')}${btn('comp-save-token', '保存', 'secondary small')}${hasToken ? btn('comp-clear-token', '清除', 'secondary small') : ''}</div>`,
          '仅独立模式启用令牌校验时需要；令牌保存在本机密钥库中，不会随普通设置导出。'
        )}
        <div class="actions" style="justify-content:flex-start;margin-top:8px">
          ${btn('comp-save-url', '保存地址并检测', 'primary small')}
          ${cfg.url ? btn('comp-clear-url', '恢复默认插件模式', 'secondary small') : ''}
        </div>
      </div>
    </details>`;

    const mb = n => (Number(n || 0) / (1024 * 1024)).toFixed(1) + ' MB';
    const storageCard = connected && health?.capabilities?.includes('storage')
      ? groupTitle('本机硬盘持久化与语音缓存') + `<div class="group pad">
          <p class="hint" style="margin:0 0 8px">花钱生成的语音会自动镜像到伴侣硬盘，清空浏览器缓存也能自动找回，不再重复扣费。</p>
          ${storageStats ? `<p class="hint" style="margin:0 0 8px">硬盘语音缓存：<strong>${storageStats.voice?.count || 0}</strong> 条（${mb(storageStats.voice?.bytes)}） · 快照：<strong>${storageStats.snapshots?.count || 0}</strong> 份</p>` : ''}
          <div class="actions" style="justify-content:flex-start;flex-wrap:wrap">
            ${btn('comp-snap', icon('download') + (busy === 'snap' ? '正在备份…' : '立即存一份硬盘快照'), 'secondary small', busy ? 'disabled' : '')}
            ${health?.capabilities?.includes('tts') ? btn('comp-copy-tts', icon('copy') + '复制免费 Edge-TTS 接口地址', 'secondary small') : ''}
          </div>
        </div>`
      : '';

    d.body.innerHTML = statusCard + musicCard + storageCard + installGuide + customSection
      + `<p class="hint" style="margin-top:10px">项目仓库：<a href="${esc(COMPANION_REPO)}" target="_blank" rel="noopener noreferrer">${esc(COMPANION_REPO)}</a></p>`;
  }

  async function probe(force = true) {
    busy = 'probe';
    paint();
    try {
      health = await api.companionHealth({ force });
      if (health?.connected && health.capabilities?.includes('storage')) {
        storageStats = await api.companionRequest('/storage/stats').catch(() => null);
      } else {
        storageStats = null;
      }
    } catch (err) {
      health = { connected: false, error: err.message || '检测失败', capabilities: [], modules: [] };
    } finally {
      busy = '';
      paint();
      onChanged(health);
    }
  }

  d.body.addEventListener('click', async e => {
    const act = e.target.closest('[data-action]')?.dataset.action;
    if (!act) return;
    try {
      if (act === 'comp-probe') {
        await probe(true);
      } else if (act === 'comp-update') {
        busy = 'update';
        paint();
        const res = await api.companionUpdate({ action: 'update', prefer: 'auto' });
        health = await api.companionHealth({ force: true });
        busy = '';
        paint();
        onChanged(health);
        ctx.notify(res.reloaded ? `伴侣后端已更新并热重载（v${res.version}）` : `已更新到 v${res.version}，请重启酒馆生效`);
      } else if (act === 'comp-reload') {
        busy = 'reload';
        paint();
        const res = await api.companionUpdate({ action: 'reload' });
        health = await api.companionHealth({ force: true });
        busy = '';
        paint();
        onChanged(health);
        ctx.notify(`伴侣后端模块已热重载（v${res.version || health?.version || ''}）`);
      } else if (act === 'comp-music-on') {
        api.companionEnableMusic(true);
        paint();
        onChanged(health);
        ctx.notify('已接入伴侣多平台音源，打开音乐 App 即可搜索播放');
      } else if (act === 'comp-music-off') {
        api.companionEnableMusic(false);
        paint();
        onChanged(health);
        ctx.notify('已停用伴侣多平台音源');
      } else if (act === 'comp-copy-git') {
        const ok = await copyText(ctx.win, TERMUX_INSTALL_CMD);
        ctx.notify(ok ? '已复制下载命令' : '没能自动复制，请长按命令框手动复制', ok ? {} : { error: true });
      } else if (act === 'comp-copy-sh') {
        const ok = await copyText(ctx.win, TERMUX_SCRIPT_CMD);
        ctx.notify(ok ? '已复制自动配置脚本命令' : '没能自动复制，请长按手动复制', ok ? {} : { error: true });
      } else if (act === 'comp-snap') {
        busy = 'snap';
        paint();
        const snap = await api.companionRequest('/storage/snapshots', { method: 'POST', body: { label: 'manual', data: { settings: api.getState() } } });
        storageStats = await api.companionRequest('/storage/stats').catch(() => storageStats);
        busy = '';
        paint();
        ctx.notify(`已保存硬盘快照：${snap.id}`);
      } else if (act === 'comp-copy-tts') {
        const ttsUrl = (health?.base || '/api/plugins/st-iphonie-companion') + '/tts/v1/audio/speech';
        const ok = await copyText(ctx.win, ttsUrl);
        ctx.notify(ok ? '已复制免费 Edge-TTS 地址，可粘贴到「引擎 → 自己的接口」（音色填 zh-CN-XiaoxiaoNeural）' : '没能自动复制，请稍后重试', ok ? {} : { error: true });
      } else if (act === 'comp-save-token') {
        const tok = d.body.querySelector('[data-field=comp-token]')?.value.trim() || '';
        if (!tok) { ctx.notify('请先粘贴独立访问令牌', { error: true }); return; }
        api.setKey('companion', tok);
        ctx.notify('独立访问令牌已保存');
        await probe(true);
      } else if (act === 'comp-clear-token') {
        api.clearKey('companion');
        ctx.notify('已清除独立访问令牌');
        await probe(true);
      } else if (act === 'comp-save-url') {
        const val = d.body.querySelector('[data-field=comp-url]')?.value.trim() || '';
        const typedTok = d.body.querySelector('[data-field=comp-token]')?.value.trim() || '';
        if (typedTok) api.setKey('companion', typedTok);
        api.saveCompanion({ url: val });
        await probe(true);
      } else if (act === 'comp-clear-url') {
        api.saveCompanion({ url: '' });
        await probe(true);
      }
    } catch (err) {
      busy = '';
      paint();
      ctx.notify(err.message || '操作失败', { error: true });
    }
  });

  paint();
  probe(true);
  return d;
}
