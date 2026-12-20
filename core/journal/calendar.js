// Universal Story Calendar, Living World Schedules, Secret Plotlines & Event Dice Engine.
// Pure module: zero DOM, zero network.
// Supports 3 mathematical skeletons covering every worldview:
//   1. 'gregorian'    — real calendar with leap years (modern, historical, campus, cyberpunk)
//   2. 'custom_cycle' — custom era, month names, days/month & weekday labels (ancient, fantasy, xianxia, sci-fi)
//   3. 'counter'      — sequential day/cycle counter with optional countdown target (infinite-flow, apocalypse, survival)

import { extractJsonObjectSlice, hasUnclosedReasoningBlock, parseLooseObject } from '../story/shared/loose-json.js';

const clip = (s, max = 180) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
};

const cleanId = (v, prefix = 'jc') => String(v || '').trim().slice(0, 64)
  || `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

const clampInt = (n, min, max, fallback) => {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
};

export const CALENDAR_SKELETONS = Object.freeze([
  { key: 'gregorian', label: '公历（现代/历史）' },
  { key: 'custom_cycle', label: '自定义历法（架空/古风）' },
  { key: 'counter', label: '天数 / 倒计时（副本/末世）' },
]);

export const CALENDAR_INJECT_MODES = Object.freeze([
  { key: 'off', label: '仅记录', note: '0 Token · 只在手账查看，不向正文注入任何日历内容' },
  { key: 'ambient', label: '自然感知', note: '轻量 1–2 行 · 让正文自然记得今日日期、氛围与公开日程（绝不剧透未揭暗线）' },
  { key: 'director', label: '导演模式', note: '包含自然感知，并允许点选暗线、随机事件或时间快进推进下轮剧情' },
]);

export const PLOTLINE_STAGES = Object.freeze([
  '伏笔潜藏',
  '草蛇灰线',
  '暗流涌动',
  '一触即发',
  '真相揭晓',
]);

export const SCHEDULE_KINDS = Object.freeze({
  routine: '日常',
  event: '日程',
  holiday: '节日',
  birthday: '纪念日',
  invite: '邀约',
});

export const CALENDAR_PRESETS = Object.freeze({
  modern: {
    key: 'modern',
    label: '现代都市',
    skeleton: 'gregorian',
    eraName: '',
    year: 2026,
    month: 5,
    day: 17,
    periods: ['清晨', '上午', '午后', '黄昏', '夜晚', '深夜'],
    weekNames: ['一', '二', '三', '四', '五', '六', '日'],
    envLabel: '天气',
    omenLabel: '今日氛围',
    holidays: [
      { month: 1, day: 1, title: '元旦' },
      { month: 2, day: 14, title: '情人节' },
      { month: 5, day: 1, title: '劳动节' },
      { month: 10, day: 1, title: '国庆日' },
      { month: 12, day: 25, title: '圣诞节' },
    ],
  },
  campus: {
    key: 'campus',
    label: '校园青春',
    skeleton: 'gregorian',
    eraName: '',
    year: 2026,
    month: 9,
    day: 12,
    periods: ['早自习', '上午课', '午休', '放学后', '晚自习', '熄灯后'],
    weekNames: ['一', '二', '三', '四', '五', '六', '日'],
    envLabel: '天气',
    omenLabel: '校园风向',
    holidays: [
      { month: 4, day: 15, title: '春季运动会' },
      { month: 9, day: 1, title: '开学日' },
      { month: 10, day: 20, title: '校园祭' },
      { month: 12, day: 31, title: '跨年晚会' },
    ],
  },
  ancient: {
    key: 'ancient',
    label: '古风朝代',
    skeleton: 'custom_cycle',
    eraName: '永安',
    year: 7,
    month: 3,
    day: 15,
    monthNames: ['正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '冬月', '腊月'],
    daysPerMonth: 30,
    weekNames: ['甲', '乙', '丙', '丁', '戊'],
    periods: ['卯时', '辰时', '午时', '申时', '酉时', '亥时', '子时'],
    envLabel: '天色节气',
    omenLabel: '朝野风声',
    holidays: [
      { month: 1, day: 15, title: '上元灯会' },
      { month: 5, day: 5, title: '端阳节' },
      { month: 7, day: 7, title: '乞巧夜' },
      { month: 8, day: 15, title: '中秋赏月' },
    ],
  },
  fantasy: {
    key: 'fantasy',
    label: '西幻魔法',
    skeleton: 'custom_cycle',
    eraName: '星历',
    year: 412,
    month: 4,
    day: 8,
    monthNames: ['霜月', '融月', '萌月', '花月', '辉月', '焰月', '穗月', '风月', '雾月', '烬月', '夜月', '星月'],
    daysPerMonth: 30,
    weekNames: ['日', '月', '火', '水', '木', '金', '星'],
    periods: ['拂晓', '晨光', '正午', '暮色', '星夜', '子夜'],
    envLabel: '天象魔潮',
    omenLabel: '城邦传闻',
    holidays: [
      { month: 4, day: 15, title: '百花庆典' },
      { month: 6, day: 21, title: '仲夏星祭' },
      { month: 12, day: 30, title: '守夜终祭' },
    ],
  },
  xianxia: {
    key: 'xianxia',
    label: '仙侠修真',
    skeleton: 'custom_cycle',
    eraName: '太初',
    year: 108,
    month: 2,
    day: 9,
    monthNames: ['孟春', '仲春', '季春', '孟夏', '仲夏', '季夏', '孟秋', '仲秋', '季秋', '孟冬', '仲冬', '季冬'],
    daysPerMonth: 30,
    weekNames: ['金', '木', '水', '火', '土'],
    periods: ['寅时吐纳', '辰时', '午时', '申时', '戌时', '子时'],
    envLabel: '灵气天象',
    omenLabel: '宗门动向',
    holidays: [
      { month: 3, day: 3, title: '宗门试剑' },
      { month: 9, day: 9, title: '秘境开启' },
    ],
  },
  cyberpunk: {
    key: 'cyberpunk',
    label: '赛博霓虹',
    skeleton: 'gregorian',
    eraName: '新历',
    year: 2099,
    month: 11,
    day: 3,
    periods: ['灰晓', '白班', '霓虹初上', '夜班', '零点后', '黑市时段'],
    weekNames: ['一', '二', '三', '四', '五', '六', '日'],
    envLabel: '酸雨与频段',
    omenLabel: '街区情报',
    holidays: [
      { month: 1, day: 1, title: '企业年报夜' },
      { month: 11, day: 11, title: '暗网大促日' },
    ],
  },
  infinite: {
    key: 'infinite',
    label: '无限流 / 副本',
    skeleton: 'counter',
    eraName: '',
    year: 1,
    month: 1,
    day: 1,
    unitPrefix: 'Day ',
    unitSuffix: '',
    cycleLabel: '当前副本',
    countdownLabel: '终局清算',
    countdownDay: 7,
    periods: ['晨雾', '白昼', '黄昏警戒', '宵禁夜', '午夜异动'],
    weekNames: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7'],
    envLabel: '副本环境',
    omenLabel: '异常征兆',
    holidays: [],
  },
  apocalypse: {
    key: 'apocalypse',
    label: '末世废土',
    skeleton: 'counter',
    eraName: '',
    year: 1,
    month: 1,
    day: 1,
    unitPrefix: '灾变第 ',
    unitSuffix: ' 天',
    cycleLabel: '幸存记录',
    countdownLabel: '寒潮逼近',
    countdownDay: 14,
    periods: ['黎明', '白昼搜寻', '黄昏返程', '夜哨'],
    weekNames: ['1', '2', '3', '4', '5', '6', '7'],
    envLabel: '气候与辐射',
    omenLabel: '营地态势',
    holidays: [],
  },
});

const WORLD_EVENT_POOLS = Object.freeze({
  modern: [
    { tone: '日常邂逅', title: '突如其来的阵雨与共用伞', detail: '街角乌云压低，雨点骤落，原本各自忙碌的脚步被迫停在同一屋檐下。', placeHint: '街头便利店檐下' },
    { tone: '暗流伏笔', title: '匿名的快递与旧照片', detail: '门卫处多了一只没有寄件人的牛皮纸袋，里面夹着一张被折过多次的旧合影。', placeHint: '大厅前台' },
    { tone: '突发变数', title: '临时停电的十分钟', detail: '整栋楼的灯光骤然熄灭，备用电源启动前，走廊里传来刻意放轻的脚步声。', placeHint: '主楼走廊' },
    { tone: '日常邂逅', title: '深夜路边摊的偶遇', detail: '刚收工不久，在热气腾腾的小店里撞见熟人独自坐着，桌边放着没动过的酒杯。', placeHint: '巷口小馆' },
    { tone: '突发变数', title: '手机弹出一条误发的语音', detail: '屏幕亮起又在三秒后迅速撤回，但前两句背景音已经泄露了对方此刻真正的位置。', placeHint: '当下所在' },
  ],
  campus: [
    { tone: '日常邂逅', title: '器材室钥匙被反锁', detail: '放学后帮忙收拾道具时门锁卡死，夕阳把整个窗台染成橘红色。', placeHint: '体育馆器材室' },
    { tone: '暗流伏笔', title: '公告栏多出一张匿名贴纸', detail: '教学楼拐角的告示板角落被人悄悄贴了半张纸条，指向旧图书馆三楼。', placeHint: '教学楼公告栏' },
    { tone: '突发变数', title: '社团经费临时抽查', detail: '学生会突然通知核对活动记录，必须赶在夕阳前补齐签字与交接。', placeHint: '学生活动室' },
    { tone: '日常邂逅', title: '天台贩卖机的最后一罐饮料', detail: '两人同时按向同一排按钮，滚下来的热饮还带着微烫的温度。', placeHint: '教学楼天台' },
  ],
  ancient: [
    { tone: '日常邂逅', title: '花朝茶肆的说书新段', detail: '街尾茶楼今日新开一折话本，说的竟与近日城中风闻隐隐暗合。', placeHint: '城南茶肆' },
    { tone: '暗流伏笔', title: '飞鸽错落檐下', detail: '一只腿系细铜筒的信鸽惊落院中，竹签上只刻了半枚 unfamiliar 的私印。', placeHint: '庭院回廊' },
    { tone: '突发变数', title: '城门午后忽查路引', detail: '鼓声骤响，府衙差役沿街盘查外来商旅，据说宫中或贵府丢了一件要紧物什。', placeHint: '青石大街' },
    { tone: '日常邂逅', title: '雨夜借宿一盏灯', detail: '长街雨骤灯稀，廊下有人提着油纸灯笼停步，顺手递来一件烘干的外氅。', placeHint: '长街檐下' },
  ],
  fantasy: [
    { tone: '日常邂逅', title: '魔导路灯集体泛蓝', detail: '傍晚的魔力潮汐异常温润，广场上的灯晶像落满星屑，集市摊贩纷纷摆出稀有夜货。', placeHint: '星辉广场' },
    { tone: '暗流伏笔', title: '公会悬赏板被撕走一页', detail: '原本高挂顶层的委托被人深夜揭下，只留下半截烧焦的火漆蜡封。', placeHint: '冒险者公会' },
    { tone: '突发变数', title: '迷雾钟声提前敲响', detail: '尚未入夜，外城哨塔便鸣起低沉警钟，边界魔兽群似乎受到了某种召唤。', placeHint: '外城瞭望塔' },
    { tone: '日常邂逅', title: '炼金工坊试饮翻车', detail: '隔壁飘来奇异的浆果香气，一瓶变色魔药正冒着会唱歌的彩色泡泡。', placeHint: '炼金工坊' },
  ],
  xianxia: [
    { tone: '日常邂逅', title: '灵泉突现朝露凝珠', detail: '晨曦未散时后山灵气忽涨三成，正是难得的同修或采药良机。', placeHint: '后山灵泉' },
    { tone: '暗流伏笔', title: '传音玉简残响半句', detail: '腰间玉简无故微热，断断续续传来一声似曾相识的呼唤后归于沉寂。', placeHint: '竹林石阶' },
    { tone: '突发变数', title: '护山大阵一瞬波动', detail: '天幕泛起涟漪，长老传令各峰清点弟子行踪，似有域外剑气掠过山门。', placeHint: '山门广场' },
    { tone: '日常邂逅', title: '坊市旧摊淘得残卷', detail: '不起眼的布摊角落压着半卷泛黄符录，摊主浑然不觉其中暗藏灵纹。', placeHint: '山脚坊市' },
  ],
  cyberpunk: [
    { tone: '日常邂逅', title: '全息广告牌故障放起老歌', detail: '高楼幕墙闪过一阵雪花，原本喧闹的商业广告被一段三十年前的旧爵士乐接管了三分钟。', placeHint: '中环天桥' },
    { tone: '暗流伏笔', title: '义体频道切入一条加密私信', detail: '本地局域网闪过一串无来源坐标，附带的校验码竟和你认识的人高度吻合。', placeHint: '霓虹巷口' },
    { tone: '突发变数', title: '安保无人机临时封锁街区', detail: '探照灯扫过潮湿路面，前方路口拉起全息警戒线，所有人必须在五分钟内绕行或躲避扫描。', placeHint: '下城交叉口' },
    { tone: '日常邂逅', title: '义体诊所门口的自动拉面机吐出双份', detail: '酸雨敲打铁皮棚，热汤香气在冷蓝霓虹下显得格外真实。', placeHint: '老街拉面摊' },
  ],
  infinite: [
    { tone: '日常邂逅', title: '安全屋门缝滑进一张手绘地图', detail: '纸背还留着淡淡的炭笔味，标注了一处尚未被规则点名的躲藏夹层。', placeHint: '安全屋门廊' },
    { tone: '暗流伏笔', title: '走廊挂钟倒走了七分钟', detail: '滴答声突然变慢，镜面映出的房间陈设与现实多了一把空椅子。', placeHint: '二楼长廊' },
    { tone: '突发变数', title: '广播播报了一条临时追加规则', detail: '电流刺啦作响后，冷静的播音宣布今晚入夜前禁止独自回应门外的呼唤。', placeHint: '副本大厅' },
    { tone: '暗流伏笔', title: 'NPC 的口癖突然出现破绽', detail: '原本循规蹈矩的引导者无意间说出了一句不该属于这个时代的词。', placeHint: '礼堂角落' },
  ],
  apocalypse: [
    { tone: '日常邂逅', title: '废墟温室里发现一株盛开的野花', detail: '破损玻璃顶下竟还留着温热湿气，几枚完好的罐头与种子袋藏在铁架后。', placeHint: '旧城温室' },
    { tone: '暗流伏笔', title: '短波电台收到一段循环摩斯码', detail: '凌晨噪点里夹着清晰的呼号，指向三十公里外标注为废弃的观测站。', placeHint: '营地电台室' },
    { tone: '突发变数', title: '沙尘暴提前三小时压境', detail: '地平线翻起昏黄高墙，外出小队必须立刻寻找掩体或急返营地。', placeHint: '荒原公路' },
    { tone: '日常邂逅', title: '流浪商队傍晚停靠围墙外', detail: '挂着煤油灯的改装卡车带来干净电池、旧书和远方幸存者聚落的新消息。', placeHint: '营地北门' },
  ],
});

/** Pure gregorian days-in-month (1-indexed month). */
export function daysInGregorianMonth(year, month) {
  const y = Number(year) || 2026;
  const m = clampInt(month, 1, 12, 1);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Pure day-of-week index (0 = Mon ... 6 = Sun) for gregorian dates. */
export function gregorianWeekday(year, month, day) {
  const d = new Date(Date.UTC(Number(year) || 2026, clampInt(month, 1, 12, 1) - 1, clampInt(day, 1, 31, 1)));
  return (d.getUTCDay() + 6) % 7;
}

export function getDaysInMonth(config, year = config?.year, month = config?.month) {
  if (!config) return 30;
  if (config.skeleton === 'gregorian') return daysInGregorianMonth(year, month);
  if (config.skeleton === 'counter') return 28; // 4-week page of sequential days
  const list = Array.isArray(config.daysPerMonth) ? config.daysPerMonth : null;
  if (list && list.length) {
    const idx = clampInt(month, 1, Math.max(1, list.length), 1) - 1;
    return clampInt(list[idx], 5, 60, 30);
  }
  return clampInt(config.daysPerMonth, 5, 60, 30);
}

export function getMonthCount(config) {
  if (!config || config.skeleton === 'gregorian') return 12;
  if (config.skeleton === 'counter') return 1;
  return Math.max(1, Math.min(24, Array.isArray(config.monthNames) && config.monthNames.length ? config.monthNames.length : 12));
}

export function makeDateKey(config, { year, month, day } = {}) {
  const sk = config?.skeleton || 'gregorian';
  if (sk === 'counter') {
    const d = Math.max(1, clampInt(day ?? config?.day ?? 1, 1, 99999, 1));
    return `D${d}`;
  }
  const y = clampInt(year ?? config?.year ?? 2026, 1, 99999, 2026);
  const m = clampInt(month ?? config?.month ?? 1, 1, getMonthCount(config), 1);
  const maxD = getDaysInMonth(config, y, m);
  const d = clampInt(day ?? config?.day ?? 1, 1, maxD, 1);
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function parseDateKey(key, config) {
  const raw = String(key || '').trim();
  const dm = /^D(\d+)$/i.exec(raw);
  if (dm) {
    return { skeleton: 'counter', year: 1, month: 1, day: Math.max(1, Number(dm[1]) || 1) };
  }
  const gm = /^(\d{1,5})-(\d{1,2})-(\d{1,2})$/.exec(raw);
  if (gm) {
    return {
      skeleton: config?.skeleton === 'custom_cycle' ? 'custom_cycle' : 'gregorian',
      year: Number(gm[1]) || 1,
      month: Number(gm[2]) || 1,
      day: Number(gm[3]) || 1,
    };
  }
  return null;
}

export function formatCalendarDate(config, dateKey = '', { includePeriod = false, short = false } = {}) {
  const cfg = config || defaultCalendarConfig();
  const parsed = parseDateKey(dateKey, cfg) || { year: cfg.year, month: cfg.month, day: cfg.day };
  const periodStr = includePeriod && cfg.period ? ` · ${cfg.period}` : '';

  if (cfg.skeleton === 'counter') {
    const base = `${cfg.unitPrefix || '第 '}${parsed.day}${cfg.unitSuffix ?? (cfg.unitPrefix?.includes('Day') ? '' : ' 天')}`;
    if (short) return base.trim();
    const prefix = cfg.cycleLabel ? `${cfg.cycleLabel} · ` : '';
    return `${prefix}${base.trim()}${periodStr}`;
  }
  if (cfg.skeleton === 'custom_cycle') {
    const names = Array.isArray(cfg.monthNames) && cfg.monthNames.length ? cfg.monthNames : CALENDAR_PRESETS.ancient.monthNames;
    const mName = names[clampInt(parsed.month, 1, names.length, 1) - 1] || `${parsed.month}月`;
    if (short) return `${mName}${parsed.day}日`;
    const era = cfg.eraName ? `${cfg.eraName} ${parsed.year}年 ` : `${parsed.year}年 `;
    return `${era}${mName}${parsed.day}日${periodStr}`;
  }
  // gregorian
  if (short) return `${parsed.month}月${parsed.day}日`;
  const era = cfg.eraName ? `${cfg.eraName} ` : '';
  const wk = (cfg.weekNames || ['一', '二', '三', '四', '五', '六', '日'])[gregorianWeekday(parsed.year, parsed.month, parsed.day)];
  return `${era}${parsed.year}年${parsed.month}月${parsed.day}日 周${wk}${periodStr}`;
}

export function defaultCalendarConfig(presetKey = 'modern') {
  const p = CALENDAR_PRESETS[presetKey] || CALENDAR_PRESETS.modern;
  return {
    skeleton: p.skeleton,
    preset: p.key,
    eraName: p.eraName || '',
    year: p.year || 2026,
    month: p.month || 1,
    day: p.day || 1,
    period: p.periods?.[0] || '清晨',
    monthNames: Array.isArray(p.monthNames) ? [...p.monthNames] : ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'],
    daysPerMonth: p.daysPerMonth || 30,
    weekNames: Array.isArray(p.weekNames) ? [...p.weekNames] : ['一', '二', '三', '四', '五', '六', '日'],
    periods: Array.isArray(p.periods) ? [...p.periods] : ['清晨', '午后', '黄昏', '深夜'],
    unitPrefix: p.unitPrefix || '第 ',
    unitSuffix: p.unitSuffix ?? ' 天',
    cycleLabel: p.cycleLabel || '',
    countdownLabel: p.countdownLabel || '',
    countdownDay: Number(p.countdownDay) || 0,
    envLabel: p.envLabel || '环境状态',
    omenLabel: p.omenLabel || '今日风向',
    locked: false,
  };
}

export function emptyCalendarStore(presetKey = 'modern') {
  return {
    version: 1,
    configured: false,
    injectMode: 'off', // 'off' | 'ambient' | 'director'
    aiSyncOnExtract: false,
    config: defaultCalendarConfig(presetKey),
    atmosphere: { env: '', omen: '', note: '' },
    schedules: [],
    plotlines: [],
    invites: [],
    notesByDate: {},
    updatedAt: 0,
  };
}

export function normalizeCalendarStore(raw) {
  const presetKey = raw?.config?.preset && CALENDAR_PRESETS[raw.config.preset] ? raw.config.preset : 'modern';
  const base = emptyCalendarStore(presetKey);
  if (!raw || typeof raw !== 'object') return base;
  const rc = raw.config && typeof raw.config === 'object' ? raw.config : {};
  const skeleton = ['gregorian', 'custom_cycle', 'counter'].includes(rc.skeleton) ? rc.skeleton : base.config.skeleton;
  const monthNames = Array.isArray(rc.monthNames) && rc.monthNames.length
    ? rc.monthNames.map(x => clip(x, 12)).filter(Boolean).slice(0, 24)
    : base.config.monthNames;
  const weekNames = Array.isArray(rc.weekNames) && rc.weekNames.length
    ? rc.weekNames.map(x => clip(x, 6)).filter(Boolean).slice(0, 10)
    : base.config.weekNames;
  const periods = Array.isArray(rc.periods) && rc.periods.length
    ? rc.periods.map(x => clip(x, 12)).filter(Boolean).slice(0, 12)
    : base.config.periods;
  const daysPerMonth = Array.isArray(rc.daysPerMonth) && rc.daysPerMonth.length
    ? rc.daysPerMonth.slice(0, 24).map(d => clampInt(d, 5, 60, 30))
    : clampInt(rc.daysPerMonth, 5, 60, base.config.daysPerMonth);
  const monthMax = skeleton === 'gregorian' ? 12 : skeleton === 'counter' ? 1 : Math.max(1, monthNames.length);
  const year = clampInt(rc.year, 1, 99999, base.config.year);
  const month = clampInt(rc.month, 1, monthMax, Math.min(base.config.month, monthMax));
  const tempCfg = { ...base.config, skeleton, year, month, monthNames, daysPerMonth };
  const dayMax = skeleton === 'counter' ? 99999 : getDaysInMonth(tempCfg, year, month);
  const day = clampInt(rc.day, 1, dayMax, Math.min(base.config.day, dayMax));
  const config = {
    skeleton,
    preset: CALENDAR_PRESETS[rc.preset] ? rc.preset : presetKey,
    eraName: clip(rc.eraName ?? base.config.eraName, 20),
    year,
    month,
    day,
    period: clip(rc.period || periods[0] || '', 16),
    monthNames,
    daysPerMonth,
    weekNames,
    periods,
    unitPrefix: String(rc.unitPrefix ?? base.config.unitPrefix).slice(0, 20),
    unitSuffix: String(rc.unitSuffix ?? base.config.unitSuffix).slice(0, 12),
    cycleLabel: clip(rc.cycleLabel ?? base.config.cycleLabel, 24),
    countdownLabel: clip(rc.countdownLabel ?? base.config.countdownLabel, 24),
    countdownDay: Math.max(0, clampInt(rc.countdownDay, 0, 99999, base.config.countdownDay || 0)),
    envLabel: clip(rc.envLabel ?? base.config.envLabel, 14),
    omenLabel: clip(rc.omenLabel ?? base.config.omenLabel, 14),
    locked: rc.locked === true,
  };

  const schedules = Array.isArray(raw.schedules)
    ? raw.schedules.filter(s => s && String(s.title || '').trim()).slice(0, 120).map(s => ({
      id: cleanId(s.id, 'sch'),
      dateKey: clip(s.dateKey || '', 24),
      timeSlot: clip(s.timeSlot || '', 16),
      title: clip(s.title, 70),
      who: clip(s.who || '', 40),
      place: clip(s.place || '', 40),
      kind: SCHEDULE_KINDS[s.kind] ? s.kind : 'event',
      note: clip(s.note || '', 180),
      repeatAnnual: s.repeatAnnual === true,
      done: s.done === true,
      from: s.from === 'ai' ? 'ai' : s.from === 'preset' ? 'preset' : 'manual',
      at: Number(s.at) || 0,
    }))
    : [];

  const plotlines = Array.isArray(raw.plotlines)
    ? raw.plotlines.filter(p => p && String(p.title || '').trim()).slice(0, 40).map(p => ({
      id: cleanId(p.id, 'pl'),
      title: clip(p.title, 70),
      stage: clip(p.stage || PLOTLINE_STAGES[1], 18),
      progress: clampInt(p.progress, 0, 100, 15),
      surface: clip(p.surface || '', 200),
      truth: clip(p.truth || '', 260),
      trigger: clip(p.trigger || '', 160),
      clues: clip(p.clues || '', 200),
      deadline: clip(p.deadline || '', 40),
      deadlineDateKey: clip(p.deadlineDateKey || '', 24),
      who: clip(p.who || '', 60),
      revealed: p.revealed === true,
      status: ['active', 'resolved', 'failed'].includes(p.status) ? p.status : 'active',
      from: p.from === 'ai' ? 'ai' : 'manual',
      at: Number(p.at) || 0,
    }))
    : [];

  const invites = Array.isArray(raw.invites)
    ? raw.invites.filter(iv => iv && String(iv.title || '').trim()).slice(0, 40).map(iv => ({
      id: cleanId(iv.id, 'inv'),
      from: clip(iv.from || '', 40),
      to: clip(iv.to || '', 40),
      direction: iv.direction === 'incoming' ? 'incoming' : 'outgoing',
      title: clip(iv.title, 70),
      dateKey: clip(iv.dateKey || makeDateKey(config), 24),
      timeSlot: clip(iv.timeSlot || '', 16),
      place: clip(iv.place || '', 48),
      note: clip(iv.note || '', 180),
      status: ['pending', 'accepted', 'done', 'declined'].includes(iv.status) ? iv.status : 'pending',
      sentToChat: iv.sentToChat === true,
      at: Number(iv.at) || 0,
    }))
    : [];

  const notesByDate = {};
  if (raw.notesByDate && typeof raw.notesByDate === 'object') {
    for (const [k, v] of Object.entries(raw.notesByDate)) {
      const dk = clip(k, 24);
      const val = clip(v, 320);
      if (dk && val) notesByDate[dk] = val;
    }
  }

  return {
    version: 1,
    configured: raw.configured === true,
    injectMode: ['off', 'ambient', 'director'].includes(raw.injectMode) ? raw.injectMode : 'off',
    aiSyncOnExtract: raw.aiSyncOnExtract === true,
    config,
    atmosphere: {
      env: clip(raw.atmosphere?.env || '', 48),
      omen: clip(raw.atmosphere?.omen || '', 72),
      note: clip(raw.atmosphere?.note || '', 140),
    },
    schedules,
    plotlines,
    invites,
    notesByDate,
    updatedAt: Number(raw.updatedAt) || 0,
  };
}

/**
 * 0-API heuristic world calendar guesser from card text, MVU world fields & storyClock time strings.
 */
export function guessWorldCalendar({
  cardText = '',
  timeText = '',
  weatherText = '',
  recentText = '',
} = {}) {
  const corpus = `${cardText}\n${timeText}\n${recentText}`;
  let presetKey = 'modern';
  if (/无限流|副本|主神空间|规则怪谈|惊悚游戏|存活天数|倒计时\s*\d+\s*天/i.test(corpus)) presetKey = 'infinite';
  else if (/末世|废土|丧尸|辐射|避难所|灾变后|感染潮/i.test(corpus)) presetKey = 'apocalypse';
  else if (/赛博|义体|霓虹|公司狗|夜之城|黑客|机械飞升|新历\s*20\d\d|2077|209\d/i.test(corpus)) presetKey = 'cyberpunk';
  else if (/修真|宗门|金丹|筑基|灵气|仙门|渡劫|飞升|炼气|师尊/i.test(corpus)) presetKey = 'xianxia';
  else if (/魔法|魔导|骑士团|帝国历|星历|精灵|龙族|公爵|领主|教会|学院魔/i.test(corpus)) presetKey = 'fantasy';
  else if (/皇上|陛下|王爷|侯府|朝廷|大梁|大晟|长安|京城|江湖|镖局|子时|卯时|午时|戌时|永安|贞观|乾隆|民国/i.test(corpus)) presetKey = 'ancient';
  else if (/校园|高中|大学|社团|教室|课间|学长|学姐|同桌|晚自习|学生会|校服/i.test(corpus)) presetKey = 'campus';

  const cfg = defaultCalendarConfig(presetKey);
  const t = String(timeText || '');

  // Try parsing explicit date or counter from storyClock / MVU time string
  const isoMatch = /(\d{4})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})/.exec(t);
  const mdMatch = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/.exec(t);
  const dayCounter = /(?:第\s*(\d{1,4})\s*[天日]|Day\s*(\d{1,4}))/i.exec(t);

  if (isoMatch) {
    cfg.skeleton = 'gregorian';
    cfg.year = clampInt(isoMatch[1], 1, 9999, cfg.year);
    cfg.month = clampInt(isoMatch[2], 1, 12, cfg.month);
    cfg.day = clampInt(isoMatch[3], 1, daysInGregorianMonth(cfg.year, cfg.month), cfg.day);
  } else if (dayCounter && (cfg.skeleton === 'counter' || !mdMatch)) {
    const n = Number(dayCounter[1] || dayCounter[2]) || 1;
    if (cfg.skeleton === 'counter') {
      cfg.day = clampInt(n, 1, 99999, 1);
    } else {
      cfg.day = clampInt(n, 1, getDaysInMonth(cfg), cfg.day);
    }
  } else if (mdMatch && cfg.skeleton !== 'counter') {
    cfg.month = clampInt(mdMatch[1], 1, getMonthCount(cfg), cfg.month);
    cfg.day = clampInt(mdMatch[2], 1, getDaysInMonth(cfg), cfg.day);
  }

  // Match period if found in timeText
  const periodMatchers = [
    [/清晨|拂晓|黎明|寅时|卯时|早自习/, 0],
    [/上午|早间|辰时|白昼/, 1],
    [/中午|午后|正午|下午|午时|午休/, 2],
    [/黄昏|傍晚|暮色|申时|酉时|放学/, 3],
    [/夜晚|晚上|夜幕|戌时|晚自习|星夜/, 4],
    [/深夜|午夜|凌晨|子时|亥时|零点|熄灯/, 5],
  ];
  for (const [re, idx] of periodMatchers) {
    if (re.test(t)) {
      cfg.period = cfg.periods[Math.min(idx, cfg.periods.length - 1)] || cfg.period;
      break;
    }
  }

  return {
    config: cfg,
    atmosphere: {
      env: clip(weatherText || '', 48),
      omen: '',
      note: '',
    },
  };
}

/**
 * Advances calendar by N periods or N days cleanly across month/year boundaries.
 */
export function advanceCalendarDate(config, { periods = 0, days = 0 } = {}) {
  const next = {
    ...config,
    monthNames: [...(config.monthNames || [])],
    weekNames: [...(config.weekNames || [])],
    periods: [...(config.periods || ['清晨', '午后', '黄昏', '深夜'])],
  };
  let extraDays = Math.trunc(Number(days) || 0);
  const stepPeriods = Math.trunc(Number(periods) || 0);

  if (stepPeriods !== 0 && next.periods.length) {
    const curIdx = Math.max(0, next.periods.indexOf(next.period));
    const total = curIdx + stepPeriods;
    const len = next.periods.length;
    const dayCarry = Math.floor(total / len);
    const wrapped = ((total % len) + len) % len;
    next.period = next.periods[wrapped];
    extraDays += dayCarry;
  }

  if (next.skeleton === 'counter') {
    next.day = Math.max(1, (Number(next.day) || 1) + extraDays);
    return next;
  }

  let y = Number(next.year) || 1;
  let m = Number(next.month) || 1;
  let d = (Number(next.day) || 1) + extraDays;
  const maxM = getMonthCount(next);

  let guard = 0;
  while (d > getDaysInMonth(next, y, m) && guard++ < 2000) {
    d -= getDaysInMonth(next, y, m);
    m += 1;
    if (m > maxM) { m = 1; y += 1; }
  }
  while (d < 1 && guard++ < 2000) {
    m -= 1;
    if (m < 1) { m = maxM; y = Math.max(1, y - 1); }
    d += getDaysInMonth(next, y, m);
  }
  next.year = Math.max(1, y);
  next.month = clampInt(m, 1, maxM, 1);
  next.day = clampInt(d, 1, getDaysInMonth(next, next.year, next.month), 1);
  return next;
}

/**
 * Builds the tactile month/cycle grid cells for rendering.
 */
export function buildCalendarMonthGrid(store, { viewYear, viewMonth, viewPage } = {}) {
  const cfg = store?.config || defaultCalendarConfig();
  const todayKey = makeDateKey(cfg);
  const weekLabels = cfg.skeleton === 'custom_cycle' && Array.isArray(cfg.weekNames) && cfg.weekNames.length
    ? cfg.weekNames
    : ['一', '二', '三', '四', '五', '六', '日'];
  const cols = Math.max(5, Math.min(7, weekLabels.length));

  if (cfg.skeleton === 'counter') {
    const pageSize = 28;
    const currentPage = Math.max(0, Number.isInteger(viewPage) ? viewPage : Math.floor((Math.max(1, cfg.day) - 1) / pageSize));
    const startDay = currentPage * pageSize + 1;
    const cells = [];
    for (let i = 0; i < pageSize; i++) {
      const dayNum = startDay + i;
      const dateKey = `D${dayNum}`;
      cells.push({
        empty: false,
        day: dayNum,
        dateKey,
        isToday: dateKey === todayKey,
        isPast: dayNum < cfg.day,
        isCountdown: cfg.countdownDay > 0 && dayNum === cfg.countdownDay,
      });
    }
    return {
      skeleton: 'counter',
      cols: 7,
      weekLabels: cfg.weekNames?.length === 7 ? cfg.weekNames : ['1', '2', '3', '4', '5', '6', '7'],
      title: `${cfg.cycleLabel || '行程进度'} · ${cfg.unitPrefix || '第 '}${startDay}–${startDay + pageSize - 1}${cfg.unitSuffix ?? ''}`,
      viewPage: currentPage,
      todayKey,
      cells,
    };
  }

  const maxM = getMonthCount(cfg);
  const y = clampInt(viewYear ?? cfg.year, 1, 99999, cfg.year);
  const m = clampInt(viewMonth ?? cfg.month, 1, maxM, cfg.month);
  const totalDays = getDaysInMonth(cfg, y, m);
  const leadingBlanks = cfg.skeleton === 'gregorian' ? gregorianWeekday(y, m, 1) : 0;
  const cells = [];
  for (let i = 0; i < leadingBlanks; i++) cells.push({ empty: true });
  for (let d = 1; d <= totalDays; d++) {
    const dateKey = makeDateKey(cfg, { year: y, month: m, day: d });
    const isPast = y < cfg.year || (y === cfg.year && (m < cfg.month || (m === cfg.month && d < cfg.day)));
    cells.push({
      empty: false,
      day: d,
      dateKey,
      isToday: dateKey === todayKey,
      isPast,
      isCountdown: false,
    });
  }
  const monthLabel = cfg.skeleton === 'custom_cycle'
    ? (cfg.monthNames?.[m - 1] || `${m}月`)
    : `${m}月`;
  const title = cfg.eraName ? `${cfg.eraName} ${y}年 · ${monthLabel}` : `${y}年 ${monthLabel}`;
  return {
    skeleton: cfg.skeleton,
    cols,
    weekLabels: weekLabels.slice(0, cols),
    title,
    viewYear: y,
    viewMonth: m,
    todayKey,
    cells,
  };
}

/**
 * Matches schedules/holidays/invites belonging to a specific dateKey (handling annual repeating birthdays/holidays).
 */
export function itemsForDate(store, dateKey) {
  const cfg = store?.config || defaultCalendarConfig();
  const parsed = parseDateKey(dateKey, cfg);
  const monthDaySuffix = parsed && cfg.skeleton !== 'counter'
    ? `-${String(parsed.month).padStart(2, '0')}-${String(parsed.day).padStart(2, '0')}`
    : '';

  const schedules = (store?.schedules || []).filter(s => {
    if (!s.dateKey) return false;
    if (s.dateKey === dateKey) return true;
    if (s.repeatAnnual && monthDaySuffix && s.dateKey.endsWith(monthDaySuffix)) return true;
    return false;
  });

  const preset = CALENDAR_PRESETS[cfg.preset];
  const presetHolidays = (preset?.holidays || [])
    .filter(h => parsed && cfg.skeleton !== 'counter' && h.month === parsed.month && h.day === parsed.day)
    .filter(h => !schedules.some(s => s.title === h.title))
    .map(h => ({
      id: `holiday_${h.month}_${h.day}`,
      dateKey,
      timeSlot: '全天',
      title: h.title,
      who: '',
      place: '',
      kind: 'holiday',
      note: '历法节庆',
      repeatAnnual: true,
      done: false,
      from: 'preset',
    }));

  const invites = (store?.invites || []).filter(iv => iv.dateKey === dateKey);
  const deadlines = (store?.plotlines || []).filter(p => p.status === 'active' && p.deadlineDateKey === dateKey);
  const note = store?.notesByDate?.[dateKey] || '';

  return {
    schedules: [...presetHolidays, ...schedules],
    invites,
    deadlines,
    note,
  };
}

/**
 * 0-API offline random world event roller returning 3 distinct choices tailored to preset, cast & current place.
 */
export function rollOfflineWorldEvents({
  preset = 'modern',
  characters = [],
  location = '',
  seed = Date.now(),
} = {}) {
  const pool = WORLD_EVENT_POOLS[preset] || WORLD_EVENT_POOLS.modern;
  const charList = (Array.isArray(characters) ? characters : []).filter(Boolean);
  const lead = charList[0] || '';
  const second = charList[1] || lead;
  const place = String(location || '').trim();

  // Deterministic-friendly shuffle seeded by `seed`
  const copy = pool.map((item, idx) => ({ item, score: ((idx + 1) * 2654435761 + Number(seed || 0)) % 997 }));
  copy.sort((a, b) => a.score - b.score);

  const chosen = copy.slice(0, 3).map(({ item }, idx) => {
    const who = idx === 0 ? lead : idx === 1 ? second : (lead && second && lead !== second ? `${lead}、${second}` : lead);
    const resolvedPlace = place && idx === 2 ? place : (item.placeHint || place || '当前场景');
    const detail = who
      ? `${item.detail}（可能牵动：${who}）`
      : item.detail;
    return {
      id: `dice_${idx}_${Math.abs(Number(seed) || 0).toString(36)}`,
      tone: item.tone,
      title: item.title,
      detail,
      who,
      place: resolvedPlace,
      from: 'offline',
    };
  });
  return chosen;
}

/**
 * Builds the 0-bloat ambient story prompt injected when injectMode is 'ambient' or 'director'.
 * Strictly excludes unrevealed secret plotline truths so characters never get spoiled!
 */
export function buildCalendarAmbientPrompt(store, { userName = '我' } = {}) {
  if (!store || store.injectMode === 'off') return '';
  const cfg = store.config || defaultCalendarConfig();
  const todayKey = makeDateKey(cfg);
  const dateLabel = formatCalendarDate(cfg, todayKey, { includePeriod: true });
  const envPart = store.atmosphere?.env ? `${cfg.envLabel || '环境'}：${store.atmosphere.env}` : '';
  const omenPart = store.atmosphere?.omen ? `${cfg.omenLabel || '氛围'}：${store.atmosphere.omen}` : '';
  const countdownPart = cfg.skeleton === 'counter' && cfg.countdownLabel && cfg.countdownDay > 0
    ? (cfg.countdownDay >= cfg.day
      ? `距「${cfg.countdownLabel}」还剩 ${cfg.countdownDay - cfg.day} 天`
      : `「${cfg.countdownLabel}」已过去 ${cfg.day - cfg.countdownDay} 天`)
    : '';

  const today = itemsForDate(store, todayKey);
  const publicEvents = [
    ...today.schedules.filter(s => !s.done).slice(0, 3).map(s => `${s.timeSlot ? `[${s.timeSlot}]` : ''}${s.title}${s.who ? `（${s.who}）` : ''}`),
    ...today.invites.filter(iv => iv.status === 'pending' || iv.status === 'accepted').slice(0, 2).map(iv => `约定：${iv.title}${iv.place ? `@${iv.place}` : ''}（${iv.direction === 'incoming' ? iv.from : iv.to || userName}）`),
  ];

  // Routines active at current period (max 2)
  const periodRoutines = (store.schedules || [])
    .filter(s => !s.dateKey && s.kind === 'routine' && (!s.timeSlot || s.timeSlot === cfg.period))
    .slice(0, 2)
    .map(s => `${s.who ? `${s.who}：` : ''}${s.title}${s.place ? `@${s.place}` : ''}`);

  const lines = [`当前日期：${dateLabel}${countdownPart ? `（${countdownPart}）` : ''}`];
  if (envPart || omenPart) lines.push([envPart, omenPart].filter(Boolean).join(' ｜ '));
  if (publicEvents.length) lines.push(`今日日程：${publicEvents.join('；')}`);
  if (periodRoutines.length) lines.push(`此时常驻动向：${periodRoutines.join('；')}`);

  if (store.injectMode === 'director') {
    const activeSurfaces = (store.plotlines || [])
      .filter(p => p.status === 'active' && p.surface)
      .slice(0, 2)
      .map(p => `「${p.title}」(${p.stage} ${p.progress}%)：${p.surface}${p.deadline ? ` [期限:${p.deadline}]` : ''}`);
    if (activeSurfaces.length) lines.push(`表层暗流参考：${activeSurfaces.join('；')}`);
  }

  return `【世界历与日程锚点（自然感知，无需机械复述）】\n${lines.join('\n')}`;
}

/**
 * Formats a calendar/invite/plotline/timeskip action into the one-shot journalActionPrompt.
 */
export function formatCalendarDirectorLine(action, userName = '我') {
  const note = action.note ? `（${clip(action.note, 120)}）` : '';
  if (action.kind === 'timeskip') return `- 剧情时间自然推进至「${clip(action.label, 60)}」${note}`;
  if (action.kind === 'invite') return `- 推进约定/邀约「${clip(action.label, 70)}」${note}`;
  if (action.kind === 'plotline') return `- 本轮顺势埋设或推进暗线「${clip(action.label, 70)}」${note}`;
  if (action.kind === 'calendar') return `- 本轮触发世界日程/偶发事件「${clip(action.label, 70)}」${note}`;
  return `- ${userName}希望推进「${clip(action.label, 70)}」${note}`;
}

/**
 * Optional 1-click AI prompt to generate a tailored world calendar, routines & initial secret plotlines.
 */
export function buildCalendarSetupPrompt({ cardName = '', cardDescription = '', recentMessages = [], userName = '我', currentConfig = null } = {}) {
  const transcript = (Array.isArray(recentMessages) ? recentMessages : [])
    .map(m => `[第 ${m.floor + 1} 楼 · ${m.speaker}] ${clip(m.text, 500)}`).join('\n');
  return [
    {
      role: 'system',
      content: [
        '你是角色扮演世界观日历设计师。请根据角色卡设定与最近剧情，生成贴合该世界观的历法、当前日期、氛围小签、角色日常日程与 1–2 条有趣的暗线伏笔。',
        '只输出一个合法 JSON 对象，不要包含多余解释：',
        '{"config":{"skeleton":"gregorian|custom_cycle|counter","preset":"modern|campus|ancient|fantasy|xianxia|cyberpunk|infinite|apocalypse","eraName":"","year":2026,"month":5,"day":17,"period":"清晨","monthNames":[],"daysPerMonth":30,"weekNames":[],"periods":["清晨","午后","黄昏","深夜"],"unitPrefix":"第 ","unitSuffix":" 天","cycleLabel":"","countdownLabel":"","countdownDay":0,"envLabel":"天气","omenLabel":"今日氛围"},"atmosphere":{"env":"","omen":""},"schedules":[{"dateKey":"","timeSlot":"上午","title":"日常或日程","who":"角色名","place":"地点","kind":"routine|event|holiday|birthday","note":""}],"plotlines":[{"title":"暗线名","stage":"草蛇灰线","progress":20,"surface":"表层假象","truth":"幕后真相","trigger":"触发条件","clues":"线索","deadline":"","who":"相关人物"}]}',
        '规则：routine 类型（常态日程）dateKey 留空字符串 ""；具体日期的日程 dateKey 按 YYYY-MM-DD（或 counter 骨架填 D数字）。不要虚构与原作冲突的设定。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: `角色卡：${cardName || '当前故事'}\n主角名：${userName}\n当前预设参考：${currentConfig?.preset || 'auto'}\n世界/角色设定摘要：${clip(cardDescription || '无', 1200)}\n\n最近正文：\n${transcript || '（暂无）'}`,
    },
  ];
}

export function parseCalendarSetupReply(raw, fallbackStore) {
  const source = String(raw || '').trim();
  const extracted = extractJsonObjectSlice(source);
  if (!extracted.json) {
    if (hasUnclosedReasoningBlock(source) || extracted.truncated) {
      throw Error('AI 生成历法时回复中断，请重试');
    }
    throw Error('AI 返回中未找到有效 JSON，请重试');
  }
  let parsed;
  try { parsed = JSON.parse(extracted.json); }
  catch {
    try { parsed = parseLooseObject(extracted.json); }
    catch { throw Error('AI 生成的历法 JSON 格式有误，请重试'); }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('AI 历法结果格式无效');
  const prev = normalizeCalendarStore(fallbackStore);
  const merged = normalizeCalendarStore({
    ...prev,
    configured: true,
    config: { ...prev.config, ...(parsed.config || {}) },
    atmosphere: { ...prev.atmosphere, ...(parsed.atmosphere || {}) },
    schedules: [
      ...prev.schedules.filter(s => s.from === 'manual'),
      ...(Array.isArray(parsed.schedules) ? parsed.schedules.map(s => ({ ...s, from: 'ai', at: Date.now() })) : []),
    ],
    plotlines: [
      ...prev.plotlines.filter(p => p.from === 'manual'),
      ...(Array.isArray(parsed.plotlines) ? parsed.plotlines.map(p => ({ ...p, from: 'ai', at: Date.now() })) : []),
    ],
    updatedAt: Date.now(),
  });
  return merged;
}

/**
 * Optional AI prompt for 3-choice tailored World Event Dice.
 */
export function buildWorldDicePrompt({ cardName = '', dateLabel = '', location = '', atmosphere = {}, characters = [], plotlines = [], recentMessages = [] } = {}) {
  const transcript = (Array.isArray(recentMessages) ? recentMessages : [])
    .slice(-4).map(m => `[${m.speaker}] ${clip(m.text, 350)}`).join('\n');
  const activePlots = (plotlines || []).filter(p => p.status === 'active').slice(0, 3)
    .map(p => `${p.title}（${p.stage}：${p.surface}）`).join('；');
  return [
    {
      role: 'system',
      content: '你是剧情事件骰子导演。结合当前日期、场景、角色与暗线，给出 3 条风格各异的今日偶发事件候选（1 条日常邂逅、1 条暗流伏笔、1 条突发变数）。只输出 JSON 对象：{"events":[{"tone":"日常邂逅|暗流伏笔|突发变数","title":"简短标题","detail":"25-70字具体事件","who":"牵涉角色","place":"地点"}]}',
    },
    {
      role: 'user',
      content: `故事：${cardName || '当前剧情'}\n日期：${dateLabel}\n当前地点：${location || '未知'}\n氛围：${atmosphere?.env || ''} ${atmosphere?.omen || ''}\n在场/相关人物：${characters.slice(0, 6).join('、') || '未知'}\n活跃暗线：${activePlots || '无'}\n最近片段：\n${transcript || '无'}`,
    },
  ];
}

export function parseWorldDiceReply(raw) {
  const source = String(raw || '').trim();
  const extracted = extractJsonObjectSlice(source);
  if (!extracted.json) throw Error('世界事件骰子返回无效，请重试');
  let parsed;
  try { parsed = JSON.parse(extracted.json); }
  catch { parsed = parseLooseObject(extracted.json); }
  const list = Array.isArray(parsed?.events) ? parsed.events : Array.isArray(parsed) ? parsed : [];
  const out = list.filter(e => e && String(e.title || '').trim()).slice(0, 3).map((e, i) => ({
    id: cleanId('', `aidice${i}`),
    tone: clip(e.tone || ['日常邂逅', '暗流伏笔', '突发变数'][i] || '偶发事件', 12),
    title: clip(e.title, 50),
    detail: clip(e.detail || '', 160),
    who: clip(e.who || '', 40),
    place: clip(e.place || '', 40),
    from: 'ai',
  }));
  if (!out.length) throw Error('未能解析出事件候选，请重试');
  return out;
}

/**
 * Builds the 0-API Visual Chronicle linking past dates to chat floors, story summaries & floor pictures.
 */
export function buildChronicleByDate({
  chat = [],
  storySummaries = [],
  config = defaultCalendarConfig(),
  floorTimeOf = () => '',
  notesByDate = {},
} = {}) {
  const byDate = {};
  const ensure = dk => {
    if (!byDate[dk]) byDate[dk] = { dateKey: dk, floors: [], summaries: [], photos: [], note: notesByDate?.[dk] || '' };
    return byDate[dk];
  };

  // Helper: map a loose time text onto a dateKey inside current calendar skeleton
  const resolveTextToDateKey = text => {
    const t = String(text || '');
    if (!t) return '';
    const iso = /(\d{4})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})/.exec(t);
    if (iso && config.skeleton !== 'counter') {
      return makeDateKey(config, { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) });
    }
    const md = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/.exec(t);
    if (md && config.skeleton !== 'counter') {
      return makeDateKey(config, { year: config.year, month: Number(md[1]), day: Number(md[2]) });
    }
    const dc = /(?:第\s*(\d{1,4})\s*[天日]|Day\s*(\d{1,4}))/i.exec(t);
    if (dc) {
      const n = Number(dc[1] || dc[2]) || 1;
      return config.skeleton === 'counter' ? `D${n}` : makeDateKey(config, { year: config.year, month: config.month, day: n });
    }
    // Check custom month names
    if (config.skeleton === 'custom_cycle' && Array.isArray(config.monthNames)) {
      for (let i = 0; i < config.monthNames.length; i++) {
        const mn = config.monthNames[i];
        if (!mn) continue;
        const idx = t.indexOf(mn);
        if (idx >= 0) {
          const tail = t.slice(idx + mn.length);
          const dm = /^\s*(\d{1,2})\s*日?/.exec(tail);
          if (dm) return makeDateKey(config, { year: config.year, month: i + 1, day: Number(dm[1]) });
        }
      }
    }
    return '';
  };

  // 1. Seed manual date notes
  for (const [dk, note] of Object.entries(notesByDate || {})) {
    if (dk && note) ensure(dk).note = note;
  }

  // 2. Link Story App summaries (if available)
  for (const sum of (Array.isArray(storySummaries) ? storySummaries : [])) {
    if (!sum || !sum.text) continue;
    const dk = resolveTextToDateKey(sum.time || sum.title || sum.text.slice(0, 120));
    if (!dk) continue;
    const bucket = ensure(dk);
    if (bucket.summaries.length < 6) {
      bucket.summaries.push({
        id: String(sum.id || ''),
        title: clip(sum.title || '', 48),
        text: clip(sum.text, 160),
        floor: Number.isInteger(sum.floor) ? sum.floor : null,
      });
    }
  }

  // 3. Scan recent chat floors (bounded to last 200 floors for O(1) snappy rendering on 2000-floor chats)
  const start = Math.max(0, chat.length - 200);
  let lastKnownDateKey = '';
  for (let i = start; i < chat.length; i++) {
    const m = chat[i];
    if (!m || m.is_system) continue;
    const tStr = String(floorTimeOf(i) || '');
    const dk = resolveTextToDateKey(tStr) || lastKnownDateKey;
    if (!dk) continue;
    lastKnownDateKey = dk;
    const bucket = ensure(dk);
    if (bucket.floors.length < 6) {
      const clean = clip(String(m.mes || '').replace(/<[^>]+>/g, ' '), 84);
      if (clean) bucket.floors.push({ floor: i, speaker: clip(m.name || (m.is_user ? '我' : '角色'), 24), preview: clean });
    }
    const pics = m.extra?.sttts_pics;
    if (pics && typeof pics === 'object' && bucket.photos.length < 4) {
      for (const entry of Object.values(pics)) {
        const url = typeof entry === 'string' ? entry : (entry?.url || entry?.path || '');
        if (url && !bucket.photos.some(p => p.url === url)) {
          bucket.photos.push({ url, floor: i });
          if (bucket.photos.length >= 4) break;
        }
      }
    }
  }

  return byDate;
}
