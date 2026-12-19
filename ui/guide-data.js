// Structured tutorial content for 设置 → 关于 → 使用指南 (lazy-loaded with ui/guide.js).
// Every app id matches ui/apps.js and every icon key matches ui/icons.js.
import {APPS_PART_A} from './guide-apps-a.js';
import {APPS_PART_B} from './guide-apps-b.js';

export const GUIDE_TABS = [
  {id: 'start', label: '起步'},
  {id: 'apps', label: '图鉴'},
  {id: 'tips', label: '手势'},
  {id: 'faq', label: '排障'},
];

export const APP_BY_ID = Object.freeze({...APPS_PART_A, ...APPS_PART_B});

export const QUICK_PATHS = [
  {
    id: 'zero-setup',
    badge: '路线 01 · 零配置',
    icon: 'chat',
    title: '不想折腾密钥？打开就能直接玩',
    summary: '聊天、朋友圈、论坛、查手机、生成器、书架和全部 19 款大小游戏都不需要额外密钥，默认直接用酒馆当前模型或纯离线运行。',
    steps: [
      '点底栏「聊天」→ 右上角「＋」选一个角色就能发私聊、红包、拍一拍或建群聊（空框点气泡让对方一起回）。',
      '聊完点顶部「带进剧情」，下一轮酒馆正文会自动接上手机里的对话。',
      '去桌面翻页玩《星轨矿车》《单人扑克地牢》《星夜幸存者》《方块世界》，或把本地 EPUB/TXT 放进「书架」一键开「文字剧场」。',
    ],
    actions: [
      {label: '看聊天板块', detail: 'chat'},
      {label: '打开聊天', app: 'chat'},
      {label: '打开书架', app: 'bookshelf'},
    ],
    keywords: '新手 零配置 聊天 朋友圈 论坛 查手机 小游戏 大游戏 书架 文字剧场',
  },
  {
    id: 'voice-setup',
    badge: '路线 02 · 角色配音',
    icon: 'wave',
    title: '3 步让酒馆角色用自己的声音说话',
    summary: '语音只在你点击声波、试听或接电话时才生成，生成过的音频自动缓存，重复听不再扣额度。',
    steps: [
      '打开「引擎」→ 语音卡袋，任选 Fish Audio、MiniMax、ElevenLabs、小米 MiMo、豆包语音或自建接口（如 GPT-SoVITS），粘贴密钥并测试连接（支持给每个密钥写备注）。',
      '打开「角色」→ 选对应角色 → 挑好音色，展开下方「语速与音量」可用锁定滑块单独微调该角色的语速与响度。',
      '回酒馆正常聊天，点台词旁小声波即可播放；想连叙述一起听可开「设置 → 正文 → 整篇朗读」，或去「听取」逐句播与导出合并 WAV。',
    ],
    actions: [
      {label: '看引擎板块', detail: 'engines'},
      {label: '去引擎填密钥', app: 'engines'},
      {label: '去角色选音色', app: 'roles'},
    ],
    keywords: '配音 语音 声波 Fish MiniMax ElevenLabs MiMo 豆包 GPT-SoVITS 音色 语速 音量 听取 密钥备注',
  },
  {
    id: 'draw-setup',
    badge: '路线 03 · 自动配图',
    icon: 'image',
    title: '给正文、论坛与聊天画面配插图（NAI / GPT / ComfyUI）',
    summary: '三家图像引擎顶栏随时切换，NovelAI Opus 免费档不扣 Anlas，会扣费前小手机一定会先弹框确认。',
    steps: [
      '在「引擎」图像卡袋填好 NovelAI 密钥（支持中转与多组连接）、通用生图（OpenAI / Gemini / 中转）接口，或本地/局域网 ComfyUI 地址。',
      '到「设置 → 正文 → 正文出图」选「回复后单独配图」「正文里顺手写」或「手动给楼层配图」；论坛配图在「论坛 → ⋯ → 配图与自动刷新」开关。',
      '在「绘图」管理画风预设、角色外貌、Vibe 参考、局部/聚焦重绘与 ComfyUI 工作流/LoRA，画完点「用这张图继续」即可变体、增强或放大。',
    ],
    actions: [
      {label: '看绘图板块', detail: 'draw'},
      {label: '去引擎配图像', app: 'engines'},
      {label: '打开绘图工作台', app: 'draw'},
    ],
    keywords: '生图 配图 绘图 论坛配图 NovelAI GPT ComfyUI LoRA Vibe 工作流 Anlas',
  },
  {
    id: 'cinema-memory',
    badge: '路线 04 · 剧场与长剧情记忆',
    icon: 'book',
    title: '把正文变成视觉小说，千楼长剧情稳稳记住',
    summary: '视觉小说把酒馆正文演出成 Galgame；「剧情」用摘要树 + 事实卡 + PPR 2.0 图谱联想稳稳兜住千楼长文，「手账」变身 JRPG 面板。',
    steps: [
      '在任意楼层右侧的小手机工具菜单里点「从这层看视觉小说」，立绘、多形象与 Live2D/VRM 模型都在「视觉小说」管理。',
      '长篇聊天打开「剧情」按需启用（卡/预设带摘要块优先选「自带摘要块」最省钱，否则选「省心全自动」）；聊到 500–1000 楼变重时点右上角「⋯ → 带着记忆开启新窗口」。',
      '打开「手账」查看 JRPG 营地、立绘人物台、互动星轨关系图与 4 列格子背包（不用强制开剧情也能独立用）。',
    ],
    actions: [
      {label: '看剧情详解', detail: 'story'},
      {label: '打开剧情', app: 'story'},
      {label: '打开视觉小说', app: 'vn'},
      {label: '打开手账', app: 'journal'},
    ],
    keywords: '视觉小说 立绘 Live2D VRM 剧情 摘要树 心境 经历 PPR 地点 新窗口 手账 背包 关系图 长剧情',
  },
  {
    id: 'music-setup',
    badge: '路线 05 · 音乐与点歌',
    icon: 'music',
    title: '3 分钟弄懂音乐 App：本机歌单、接音源与正文 BGM',
    summary: '小手机不自带音乐源，但你可以 0 门槛导入本机歌/ZIP，或 1 分钟接入 Go Music / 网易云 API 搜歌、开正文背景音乐和聊天一起听。',
    steps: [
      '只听本机歌：进「音乐 → 歌单 → 添加本机的歌」多选 MP3/FLAC/M4A 或整包 ZIP（同名 .lrc 歌词会自动配好），离线就能播。',
      '想搜网上的歌：点「音乐」右上角设置 → 音源 → 添加音源；最省心是跑一个 Go Music（go-music-api）或网易云 API，填地址后点「按这个格式填」再点「用『晴天』试一试」保存（手机连电脑要填电脑局域网 IP）。',
      '想让剧情自动配 BGM：在音乐设置里把「背景音乐」设为「点一下才放」或「自动放」，收起小手机后顶部会变成灵动岛音乐小窗边看正文边听。',
    ],
    actions: [
      {label: '看音乐保姆级板块', detail: 'music'},
      {label: '打开音乐', app: 'music'},
    ],
    keywords: '音乐 音源 Go Music 网易云 歌单 本机歌 lrc 歌词 背景音乐 bgm 写歌 Suno 晴天 30秒试听',
  },
];

export const APP_CATALOG = [
  {
    group: '手机里的社交与日常',
    desc: '私聊群聊、朋友圈、打电话、逛论坛、查手机与创意生成，和酒馆剧情按需互通',
    items: [APP_BY_ID.chat, APP_BY_ID.forum, APP_BY_ID.peek, APP_BY_ID.generator],
  },
  {
    group: '核心配置：引擎、角色与预设',
    desc: '填密钥、绑音色、调外貌、改格式与筛选世界书，配一次全手机通用',
    items: [APP_BY_ID.engines, APP_BY_ID.roles, APP_BY_ID.presets],
  },
  {
    group: '记忆、演出与声音氛围',
    desc: '千楼长剧情记忆、JRPG 手账、视觉小说剧场、台词播放与拟音混音台',
    items: [APP_BY_ID.story, APP_BY_ID.journal, APP_BY_ID.vn, APP_BY_ID.listen, APP_BY_ID.library, APP_BY_ID.sounds],
  },
  {
    group: '听歌、看书、画图与创作',
    desc: '音乐音源与写歌、书架文字剧场、三引擎绘图、画板、绘本、衣柜、助手、相册、备忘与浏览',
    items: [
      APP_BY_ID.music, APP_BY_ID.bookshelf, APP_BY_ID.draw, APP_BY_ID.paint,
      APP_BY_ID.picbook, APP_BY_ID.wardrobe, APP_BY_ID.assistant,
      APP_BY_ID.gallery, APP_BY_ID.notes, APP_BY_ID.browser,
    ],
  },
  {
    group: '游戏、账本、日志与系统设置',
    desc: '19 款离线大小游戏、用量账本、排障黑匣子与外观/分区/同步总控',
    items: [APP_BY_ID.games, APP_BY_ID.indie, APP_BY_ID.ledger, APP_BY_ID.logs, APP_BY_ID.settings],
  },
];

export const GESTURE_TIPS = [
  {
    icon: 'sliders',
    title: '防误触「锁定滑块」手感',
    body: '音量、角色语速/音量、音乐音量、LoRA 权重和视觉小说透明度滑块都带滚动保护：正常上下滑页面不会被误拖，按住圆点稍停或横向轻拨即可顺滑调节。',
    tag: '设置 · 角色 · 绘图 · 音效 · 音乐 · 视觉小说',
  },
  {
    icon: 'play',
    title: '文字剧场 & 视觉小说通用手势',
    body: '轻点右侧下一句、点左侧回上一句；手指左右滑动带跟手回弹切句；长按空白处 0.5 秒触发快进，松手即停。视觉小说里上滑看台词记录、下滑隐藏对话框看完整立绘。',
    tag: '电脑热键：Space / 方向键 / Ctrl 快进 / Esc 退出',
  },
  {
    icon: 'hand',
    title: '顶部下滑「控制中心」与桌面小组件',
    body: '从手机顶栏右上往下拉呼出控制中心（调音量、切日夜/主题、关动态壁纸或锁屏）；桌面第一页右滑进入「今天」小组件页；电脑端按住顶部横条拖动位置、双击回右侧。',
    tag: '全屏通用',
  },
  {
    icon: 'volume',
    title: '图层式滑动列表：左滑操作 · 右滑多选建组 · 长按拖拽',
    body: '在角色、画风、音效、音频收藏、助手会话和聊天窗口列表里，左滑呼出单行操作，右滑多选批量建组/合并/删除，长按条目上下拖拽排序；电脑支持右键、Ctrl/⌘ 多选与拖拽。',
    tag: '角色 · 绘图 · 音效 · 收藏 · 助手 · 聊天',
  },
  {
    icon: 'bookmark',
    title: '正文划选文字：一键「画图」或「收录」金句',
    body: '在酒馆正文选中同一楼里的句子，选区旁会弹出画笔（生插图放该段末尾）与收录（存进备忘录 → 收录剪报馆）。划句生图在「设置 → 正文出图」开关，划句收录在「备忘录 → 收录」右上角开关。',
    tag: '酒馆正文 · 备忘录 · 书架',
  },
  {
    icon: 'story',
    title: '千楼长剧情提速：带着记忆开新窗口',
    body: '单个酒馆聊天超过 500–1000 楼时页面 DOM 会变重。打开「剧情」→ 右上角「⋯」→「带着记忆开启新窗口」，原存档完整保留，新窗口自动继承阶段总结、全部事实卡、近期未归档摘要与手账记录。',
    tag: '长篇必备',
  },
  {
    icon: 'download',
    title: '跨设备不断档：保存到酒馆 & 密码加密备份',
    body: '打开「设置 → 保存到酒馆」后，聊天记录、记忆、相册、音乐、主题、衣柜和大游戏《南极结界》会自动存进你自己的酒馆目录同步；换设备迁密钥时用「备份到文件」并勾上加密密钥（设 ≥6 位密码）。',
    tag: '多设备同步',
  },
];

export const FAQ_ITEMS = [
  {
    q: '音乐 App 为什么搜不到歌，或者提示播放链接为空 / 只有 30 秒试听？',
    a: '小手机出于版权合规不自带音源，需先导入本机歌，或在「音乐 → 右上角设置 → 音源」添加音源（最省心是跑 Go Music 或网易云 API，填地址点「按这个格式填」）。拿不到播放链接或只有 30 秒试听通常是：① 后端未登录（在 Go Music 编辑页点扫码或贴 Cookie）；② 手机/云酒馆代理被网易云判海外 IP（新版网易云 API 需带 &randomCNIP=true）；③ 手机连电脑后端时误填了 127.0.0.1（必须填电脑局域网 IP）；④ 未开启酒馆 config.yaml 的 enableCorsProxy: true。',
    actions: [{label: '看音乐保姆级板块', detail: 'music'}, {label: '打开音乐', app: 'music'}],
    keywords: '音乐 音源 空链接 30秒 试听 Go Music 网易云 代理 enableCorsProxy 局域网 扫码 Cookie',
  },
  {
    q: '剧情 App 三种模式怎么选？为什么更推荐「自带摘要块」？',
    a: '「省心全自动」每轮正文后都要额外调一次模型写摘要，既耗额度又受模型响应波动影响。如果你的角色卡或预设本身会输出摘要（无论是 <bakemono> 还是自定义的 <摘要></摘要>），首选「自带摘要块」并在设置里填好标签名，零每轮额外请求、最稳最省钱；没有自带摘要块时再选「省心全自动」。',
    actions: [{label: '看剧情详解板块', detail: 'story'}, {label: '打开剧情', app: 'story'}],
    keywords: '剧情 自带摘要块 省心全自动 摘要标签 bakemono 模式 选择',
  },
  {
    q: '台词旁边没有声波，或点声波没声音怎么办？',
    a: '先看「设置 → 正文 → 正文语音」是不是开着，以及「设置 → 正文 → 更多」里有没有误开「隐藏正文点击按钮」。如果只有字幕没声音，说明角色还没在「角色」App 绑定音色；若点击报红，点红色提示条直达「日志」查看服务商返回的原话。',
    actions: [{label: '去自检', selfCheck: true}, {label: '看角色板块', detail: 'roles'}, {label: '去角色页', app: 'roles'}],
    keywords: '声波 没声音 语音 报错 日志 隐藏',
  },
  {
    q: '豆包语音或 Fish Drama 3 提示「酒馆关着转发」怎么办？',
    a: '这两个接口服务器不允许浏览器直连。请打开酒馆根目录 config.yaml，将 enableCorsProxy 设为 true 并彻底重启酒馆。如果用的是开不了转发的云酒馆或 TauriTavern，请按使用说明「豆包语音」里的 Cloudflare Workers 脚本免费搭一个专属中转，或填入兼容中转地址。',
    actions: [{label: '看引擎板块', detail: 'engines'}, {label: '去引擎检查', app: 'engines'}],
    keywords: '豆包 火山 Fish Drama 3 enableCorsProxy CORS 转发 中转 TauriTavern 云酒馆',
  },
  {
    q: '密钥在官网明明能用，在小手机里却报 401？',
    a: '常见原因是复制时多带了空格、换行或看不见的字符。回官网重新复制粘贴保存，核对「引擎」卡片或密钥行上显示的末尾 4 位（还可以点 ⋯ 给每个号写备注防混淆）。ElevenLabs 免费号在部分代理节点下容易被风控停用。',
    actions: [{label: '去引擎核对', app: 'engines'}],
    keywords: '401 密钥 key 备注 ElevenLabs Fish NovelAI 报错',
  },
  {
    q: 'Fish 网页订阅在手机或 TauriTavern 里怎么完成登录？',
    a: '在「引擎 → Fish Audio」顶部选「网页订阅积分」发起授权。普通手机浏览器授权后回调页会自动收尾，切回原酒馆标签页等几秒即可；TauriTavern 在系统浏览器授权后会跳到授权返回页，点「复制本次授权码」，回小手机「Fish → 管理连接 → 连接诊断」粘贴点完成即可，不要反复发验证码。',
    actions: [{label: '看引擎板块', detail: 'engines'}, {label: '打开引擎', app: 'engines'}],
    keywords: 'Fish 订阅 授权码 TauriTavern 回调 登录 积分',
  },
  {
    q: '找不到酒馆楼层右侧的小手机工具按钮？',
    a: '打开「设置 → 正文 → 更多」，先确认「隐藏正文点击按钮」处于关闭状态，再把下方的「楼层工具按钮」打开。如果想配全屏美化卡不想在正文插按钮，保持隐藏并改从「听取」「绘图」「视觉小说」App 里操作就行。',
    actions: [{label: '去自检', selfCheck: true}],
    keywords: '楼层 按钮 消失 隐藏 美化卡 工具菜单',
  },
  {
    q: '用 Luker / 改版酒馆，或者开 Branch 分支后怕串档？',
    a: '小手机已内置无 integrity / 无 CHAT_CHANGED 酒馆的静默切档拦截，以及分支分叉点自动识别与回滚。在改版酒馆切换存档后，稍微等 1–2 秒让首轮校验完成再发消息即可；也可随时点「自检」确认当前酒馆与分支状态。',
    actions: [{label: '去自检', selfCheck: true}, {label: '打开剧情', app: 'story'}],
    keywords: 'Luker 串档 分支 branch 改版酒馆 切换存档 integrity',
  },
  {
    q: '手机或套壳酒馆更新后，自检仍显示旧版本怎么办？',
    a: '手机浏览器或套壳 App（如 TauriTavern / 安卓 WebView）常会强缓存旧版 JS 文件。卸载重装若仍提示实际运行版本偏旧，请执行「强制刷新」或清理该酒馆地址的浏览器站点缓存后再重新打开。',
    actions: [{label: '去自检', selfCheck: true}],
    keywords: '更新 缓存 旧版本 实际运行版本 TauriTavern 手机 刷新',
  },
  {
    q: 'ComfyUI 连不上或读不到模型与 LoRA？',
    a: '确认 ComfyUI 已启动；若酒馆在手机上、ComfyUI 在电脑上，地址必须填电脑局域网 IP 且 ComfyUI 加 --listen。读不到模型/LoRA 列表时，在「引擎 → ComfyUI → 读不到节点和文件列表？」确认走酒馆代理（需 enableCorsProxy: true）或浏览器直连（需 --enable-cors-header）。',
    actions: [{label: '看绘图板块', detail: 'draw'}, {label: '去引擎检查', app: 'engines'}],
    keywords: 'ComfyUI 工作流 LoRA 跨域 模型 连接失败 局域网',
  },
  {
    q: '和其他总结、记忆、美化卡插件一起用要注意什么？',
    a: '小手机发给模型时会自动剔除旧楼层的配音与出图标签，不用自己写正则。如果在别的记忆/总结插件里需要排除小手机标签，填入配对标签名 i-tts、i-img、iphonie（有更早楼层一并加上 tts、img、phone、sfx、ambience、bgm、outfit）。',
    actions: [{label: '看预设板块', detail: 'presets'}, {label: '打开预设', app: 'presets'}],
    keywords: '记忆插件 总结插件 正则 标签 共存 冲突 TH-render 美化卡 i-tts i-img iphonie',
  },
];
