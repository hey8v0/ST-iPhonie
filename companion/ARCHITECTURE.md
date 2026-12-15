# ST-iPhonie Companion 架构与多 AI 协作开发规范

`ST-iPhonie-companion` 是 ST-iPhonie 的统一可选 SillyTavern 服务端插件（同时支持独立 Node 运行）。
设计目标是：**零外部 npm 依赖、一个文件夹安装、前端一键更新且尽量免重启、多模块隔离方便多位开发者/AI 并行扩展**。

## 目录结构

```
st-iphonie-companion/
├── index.js            # 薄壳入口（极少改动，负责 SillyTavern init/exit 与热重载 core.mjs）
├── standalone.mjs      # 独立服务入口（无权动 plugins/ 的用户可用 node standalone.mjs）
├── core.mjs            # 模块挂载中心、/health、/events (SSE)、/system/update、/system/reload
├── updater.mjs         # 安全自更新（git pull --ff-only 或从同机 ST-iPhonie 扩展目录同步，严格保护 data/）
├── manifest.json       # 版本号、protocolVersion、仓库地址
├── data/               # 运行期用户私有数据（Cookie/缓存/游戏存档等，git 忽略且更新绝不触碰）
├── lib/
│   ├── router.mjs      # 零依赖轻量路由（兼容 SillyTavern Express 与原生 Node HTTP）
│   ├── http.mjs        # 带 SSRF 防护、超时、Referer/UA 与 HTTP Range 流式代理的上游请求库
│   ├── store.mjs       # 防路径穿越的命名空间 JSON / 二进制原子持久化
│   ├── cookies.mjs     # 平台凭证保险箱（data/secrets/cookies.json，永不向前端明文回显 Cookie）
│   ├── events.mjs      # 进程内事件总线 + SSE (/events) 实时推送
│   └── scheduler.mjs   # 生命周期托管定时器（热重载或退出自动清理，防定时任务泄漏）
└── modules/
    ├── bilibili/       # B 站完整模块（扫码登录、推荐/热门/排行/搜索/收藏夹、多P、评论、弹幕、视频与仅音频流）
    ├── music/          # Go-Music 协议兼容的多平台聚合音源（B站/网易云/QQ/酷我/咪咕/5sing/Jamendo + 自动换源）
    ├── proxy/          # 防盗链图片代理、安全网页抓取、免鉴权冲突接口转发
    └── hooks/          # 面向未来的扩展底座（游戏/应用命名空间 KV 持久化、推送通道注册、事件广播）
```

## 新增模块契约（供多个 AI 并行开发）

任何新功能（如小红书浏览、角色后台主动触发消息、手机推送通知、大游戏/小游戏后端、硬盘语音缓存等）只需遵循以下契约：

1. 在 `modules/<module-id>/index.mjs` 导出 `register<Name>Module(router, ctx)`：
   ```js
   export async function registerMyModule(router, ctx) {
     // ctx 提供: { pluginRoot, manifest, store, cookies, events, scheduler, fetcher, getModule }
     router.get('/ping', ({ json }) => json({ ok: true }));
     return {
       id: 'my-module',            // 唯一模块 ID
       name: '我的模块',
       version: '1.0.0',
       mountPath: 'my-module',     // 挂载前缀 -> /api/plugins/st-iphonie-companion/my-module/*
       capabilities: ['my-module'],// 暴露给前端 /health 探测
       api: {},                    // 可选：暴露给其他模块通过 ctx.getModule('my-module').api 复用
       dispose() {                 // 可选：热重载或退出时清理资源
       },
     };
   }
   ```
2. 在 `core.mjs` 中引入并 `await mountModule(registerMyModule)`。
3. 严禁引入未声明的外部 `npm` 依赖（必须使用 Node 18+ 原生 API）。
4. **安全红线**：
   - 任何代理/下载接口必须调用 `assertPublicUrl()` 阻断内网/本机 SSRF；
   - 平台 Cookie 统一通过 `ctx.cookies` 读写，**绝不**向前端返回原始 `SESSDATA` / `MUSIC_U` 等凭据；
   - 持久化文件统一通过 `ctx.store` 写入 `data/`，禁止拼接未校验路径；
   - 后台定时任务统一通过 `ctx.scheduler` 注册，确保热重载不泄漏定时器。
5. 每次新增接口/功能时，在 `manifest.json` 递增版本号，并补充独立 Node 单测（使用注入的 mock `fetcher` 与临时 `dataDir`，不访问外网）。
