// The self-check report: facts gathered in the tavern page become sections of findings and a plain-text report that
// can be copied and sent to whoever is helping. Nothing here reads or prints keys.

const ENGINE_NAMES = {fish: 'Fish Audio', mini: 'MiniMax', eleven: 'ElevenLabs', mimo: '小米 MiMo', doubao: '豆包语音', breeze: 'Breeze Blue', custom: '自己的接口', nai: 'NovelAI', gpt: '通用生图'};
const DRAW_NAMES = {nai: 'NovelAI', gpt: '通用生图', comfy: 'ComfyUI'};
const MARKS = {ok: '✓', warn: '⚠', error: '✗', info: '·'};
const item = (level, label, detail = '') => ({level, label, detail: String(detail ?? '')});
const time = at => new Date(at).toLocaleString('zh-CN', {hour12: false});

/** facts → {sections: [{title, items: [{level, label, detail}]}], text, counts: {ok, warn, error, info}} */
export function buildReport(f) {
  const sections = [];
  const add = (title, items) => { if (items.length) sections.push({title, items}); };

  const copies = f.plugin?.copies || [];
  add('插件', [
    item('info', '版本', f.plugin?.version || '读不到'),
    ...(f.plugin?.runtime?[item(f.plugin.version&&f.plugin.version!==f.plugin.runtime?'warn':'info','实际运行版本',f.plugin.runtime+(f.plugin.version&&f.plugin.version!==f.plugin.runtime?'；与已安装版本不同，请刷新酒馆后再检查（手机或套壳酒馆若重装仍如此，请强刷或清浏览器站点缓存）':''))]:[]),
    copies.length > 1
      ? item('error', `装了 ${copies.length} 份插件`, `同时加载了：${copies.join('、')}。只留一份，把其余的文件夹删掉后刷新页面。`)
      : f.plugin?.oldCopy
        ? item('error', '还装着旧版 ST-TTS', '「ST-TTS · 角色对白」也在运行，会抢走小手机的连接（显示“设置页面未连接”）、重复画声波。在扩展管理里删除它，然后刷新页面。')
        : item('ok', '只装了一份')
  ]);

  const tv = f.tavern || {};
  add('酒馆', [
    item('info', '版本', tv.version || '读不到'),
    ...(tv.host === 'tauri' ? [item('info', '运行环境', 'TauriTavern（套壳酒馆，已启用独立视口与键盘适配）')] : []),
    tv.mode === 'hook'
      ? item('ok', '显示方式', '消息格式钩子（1.19 及以上）')
      : item('ok', '显示方式', '兼容方式（1.13.2～1.18：酒馆画完回复后再画一次）'),
    ...(tv.hasChatChanged === false ? [item('warn', '酒馆缺少切档事件', '当前酒馆分支没有公开 CHAT_CHANGED 事件（如部分改版 / Luker 酒馆）；小手机已启用静默切档兜底，切换存档后请稍候片刻再操作。')] : []),
    ...(tv.hasIntegrity === false ? [item('warn', '当前聊天缺少 integrity 标识', '常见于 Luker 或较旧的酒馆分支；小手机会改用文件名与首楼指纹隔离存档，切档后如发现旧痕迹可到「剧情」检查。')] : []),
    ...(tv.thRender ? [item('info', '检测到前端卡 / 内嵌渲染', '当前聊天区使用了前端渲染（如酒馆助手 / .TH-render）；图片与声波占位符已开启兼容还原。')] : []),
    ...(f.extensions?.length ? [item('info', '已加载的第三方插件', f.extensions.join('、'))] : [])
  ]);

  const ch = f.chat;
  if (ch?.open) {
    const partNames = {card: '按角色卡分开', chat: '按聊天分开', none: '所有聊天共用'};
    const chatItems = [
      ch.spacePending
        ? item('warn', '手机分区正在等待酒馆就绪', '尚未拿到当前聊天的独立标识，已暂缓读写以防串档；刷新页面或重新打开该聊天即可恢复。')
        : item('ok', '手机分区', partNames[ch.partition] || '所有聊天共用'),
      ...(ch.branch ? [item('info', '当前是分支存档', `分自「${ch.mainChat || '原聊天'}」，小手机会按分叉点隔离本分支的记忆与事实卡。`)] : []),
      ...(ch.floors >= 500
        ? [item('warn', `当前聊天已有 ${ch.floors} 楼`, '超长楼层会让酒馆和浏览器变慢；可在「剧情 → 右上角 ⋯ → 带着记忆开启新窗口」轻装续聊，原聊天会完整保留。')]
        : [item('info', '当前楼层数', `${ch.floors} 楼${ch.hiddenReplies ? `（含 ${ch.hiddenReplies} 层已隐藏的 AI 回复，仍可正常配音与回听）` : ''}`)]),
      ...(ch.storyConflicted ? [item('error', '剧情记忆插件冲突', '检测到同款记忆插件同时启用，小手机剧情模块已自动退回只读模式以防互相覆盖。')] : []),
    ];
    add('当前聊天与存档隔离', chatItems);
  }

  const pf = f.perf;
  if (pf && typeof pf === 'object') {
    const perfItems = [
      item(
        pf.grade === 'heavy' ? 'warn' : 'ok',
        `页面流畅度评估：${pf.gradeLabel || (pf.grade === 'heavy' ? '负载偏重' : pf.grade === 'moderate' ? '轻微负载' : '流畅')}`,
        `已渲染 ${pf.renderedFloors || 0} 层 / 共 ${pf.totalFloors || 0} 楼 · 聊天区 DOM ${(pf.domNodes || 0).toLocaleString()} 个${pf.iframes || pf.thRenders ? ` · 前端内嵌 ${Math.max(pf.iframes || 0, pf.thRenders || 0)} 处` : ''}${pf.worstLongTaskMs ? ` · 最长主线程阻塞 ${pf.worstLongTaskMs} ms` : ''}`,
      ),
      ...(pf.lazyPending > 0
        ? [item('ok', `视口懒加载已生效（屏幕外暂缓 ${pf.lazyPending} 层）`, '滚到对应楼层时才会按需装饰声波与图片，避免千楼存档一次性卡顿。')]
        : []),
      ...(Array.isArray(pf.bottlenecks) ? pf.bottlenecks.map(b => item(b.level || 'info', b.label, b.detail)) : []),
    ];
    add('性能与卡顿体检', perfItems);
  }

  const b = f.browser || {};
  const storage = b.storage?.quota ? b.storage.usage / b.storage.quota : null;
  add('浏览器', [
    b.secure === false ? item('info', '用局域网 / http 地址打开', '大部分功能照常；只有「备份带上密钥」（要加密）用不了，复制按钮在个别浏览器里可能不灵。想全都能用，用 localhost 或 HTTPS 打开酒馆。') : item('ok', '安全地址'),
    b.audio === false ? item('error', '不支持网页音频', '请换用或更新浏览器。') : item('ok', '可以播放音频'),
    b.indexedDB === false ? item('error', '本地存储不可用', '可能开了无痕模式或禁用了网站数据，收藏、相册和缓存都存不下来。') : item('ok', '本地存储可用'),
    ...(b.probe?.keep ? [item('error', '本地存储写不进去', `这个环境里连新建一个存储都不行：${b.probe.keep}`)] : []),
    ...(b.probe?.file ? [item('error', '本地存储存不了文件', `相册、语音缓存这些带文件的存不下来：${b.probe.file}`)] : []),
    ...(b.probe?.stores || []).filter(s => s.error).map(s => item('error', `读不了${s.label}`, `${s.error}（${s.name}）。把这份报告发给作者看；重启和刷新都不好的话，多半是这个库本身出了问题`)),
    ...(storage === null ? [] : [item(storage > 0.9 ? 'warn' : 'info', '本地存储用量', `${mb(b.storage.usage)} / ${mb(b.storage.quota)}${storage > 0.9 ? '，快满了，可以清理语音缓存' : ''}`)]),
    ...(b.localStorage ? [item(b.localStorage.bytes > 4.5 * 1024 ** 2 ? 'warn' : 'info', 'localStorage 用量', `${Math.round(b.localStorage.bytes / 1024)} KB / 约 5 MB（酒馆和所有插件共用这一份）${b.localStorage.bytes > 4.5 * 1024 ** 2 ? '，快满了：别的插件或酒馆存了很多东西，满了以后它们可能存不了设置' : ''}`)] : []),
    ...(b.keys === 'localStorage' ? [item('warn', '密钥存在 localStorage', '这个浏览器打不开数据库，密钥退回存在 localStorage；它满了的话密钥会存不上。')] : b.keys ? [item('ok', '密钥存在浏览器数据库', '不占 localStorage，别的插件把它占满也不影响')] : []),
    ...(b.agent ? [item('info', '浏览器', b.agent)] : [])
  ]);

  const v = f.voice || {};
  const silent = (v.roles || []).filter(r => !r.voice).map(r => r.name);
  add('配音', [
    v.enabled === false ? item('warn', '正文语音已关闭', '设置 → 正文 → 正文语音。关着的时候不会要求模型写语音标签，也不显示声波。') : item('ok', '正文语音已打开'),
    item('info', '当前预设', `${v.preset || '（没有）'} · 插入位置 ${v.injection || '未知'}`),
    item('info', '台词格式', v.format || '（没有）'),
    !(v.roles || []).length ? item('info', '还没有角色', '在正文里点一次声波，或者在「角色」里添加。')
      : silent.length ? item('warn', `${silent.length} 个角色还没选音色`, silent.join('、')) : item('ok', `${v.roles.length} 个角色都选好了音色`)
  ]);

  const keys = [];
  for (const [engine, k] of Object.entries(f.keys || {})) {
    const name = ENGINE_NAMES[engine] || engine;
    if (!k.set) { if (k.needed) keys.push(item('error', `${name} 没有密钥`, k.needed)); continue; }
    if (k.check === 'ok') keys.push(item('ok', `${name} 密钥可用`, k.detail));
    else if (k.check === 'error') keys.push(item('error', `${name} 密钥检查失败`, k.detail));
    else keys.push(item('info', `${name} 已填写密钥`, k.detail || '没有免费的检查方法，播放时才知道能不能用'));
  }
  add('密钥', keys.length ? keys : [item('info', '还没有填写任何密钥')]);

  const d = f.draw;
  if (d && (d.enabled || d.engine !== 'nai')) add('绘图', [
    item('info', '用哪个画', DRAW_NAMES[d.engine] || d.engine),
    ...(d.comfy ? [item(d.comfy.model || d.comfy.workflow ? 'info' : 'warn', 'ComfyUI', `${d.comfy.url} · ${d.comfy.model || '还没选模型'} · ${d.comfy.workflow ? '自定义工作流' : '默认工作流'}`)] : [])
  ]);

  const r = f.reply;
  if (!r) add('最近一条回复', [item('info', '当前聊天还没有角色回复')]);
  else {
    const items = [item('info', '消息', `#${r.id}${r.name ? ' · ' + r.name : ''}`)];
    if (r.streaming) items.push(item('info', '正在生成中', '生成结束后再查一次更准确。'));
    if (!r.tags && !r.lines) items.push(item(v.enabled === false ? 'info' : 'warn', '没有语音标签', '模型没有按格式写台词。可以重新生成，或者检查预设是不是插进去了。'));
    else items.push(item(r.lines ? 'ok' : 'warn', `认出 ${r.lines} 句台词`));
    for (const p of r.problems || []) items.push(item('warn', `${p.role || '未写角色'}：${p.reason}`, p.snippet));
    if (r.lines && v.wavesHidden) items.push(item('info', '正文点击按钮已隐藏', '可以在「听取」里播放；设置 → 配音 → 隐藏正文点击按钮。'));
    if (r.lines && v.enabled !== false && !v.wavesHidden) {
      if (!r.inChat) items.push(item('error', '在聊天区里找不到这条消息', '可能被美化主题或前端卡换了显示方式。'));
      else if (!r.waves) items.push(item('error', '认出了台词，但正文里没有画出声波',
        r.iframes ? `这条消息里有 ${r.iframes} 个内嵌页面（前端卡或酒馆助手的界面），声波可能被放进去了，里面的点击传不到插件。` : '刷新页面试试；还不行就把这份报告发出来。'));
      else items.push(item('ok', `正文里画出了 ${r.waves} 个声波`));
      if (r.framed) items.push(item('info', '声波已从前端卡中还原', '这条回复里有代码框或前端美化把声波包进了内嵌页面，小手机已自动移回可点击位置。'));
      if (r.stale) items.push(item('warn', `${r.stale} 个声波是刷新前画的`, '点一下会重新画好；经常出现的话，可能有插件缓存了旧的消息。'));
      if (r.covered) items.push(item('warn', '上次检测到声波遮挡',
        `上次检查时，一枚可见声波上方命中了 ${r.covered}。这是当时该位置的记录，不代表声波始终无法点击；打开其他面板也会出现，不能单凭它判断兼容故障。`));
    }
    add('最近一条回复', items);
  }
  if (f.errors?.length) add('最近的提示', f.errors.slice(-10).map(e => item(e.kind === 'error' ? 'warn' : 'info', time(e.at), e.message)));

  const counts = {ok: 0, warn: 0, error: 0, info: 0};
  for (const s of sections) for (const i of s.items) counts[i.level]++;
  return {sections, counts, text: reportText(f, sections, counts)};
}

function mb(bytes) { return bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + ' GB' : Math.round(bytes / 1024 ** 2) + ' MB'; }

function reportText(f, sections, counts) {
  const lines = [`ST-iPhonie 自检报告 · ${time(f.at || Date.now())}`, `问题 ${counts.error} · 提醒 ${counts.warn} · 正常 ${counts.ok}`, ''];
  for (const s of sections) {
    lines.push(`【${s.title}】`);
    for (const i of s.items) lines.push(`${MARKS[i.level]} ${i.label}${i.detail ? '：' + i.detail.replace(/\s*\n\s*/g, ' ') : ''}`);
    lines.push('');
  }
  lines.push('（报告里没有密钥。）');
  return lines.join('\n');
}
