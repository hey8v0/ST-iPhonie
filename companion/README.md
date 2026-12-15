# ST-iPhonie Companion

ST-iPhonie 的统一可选 SillyTavern 服务端伴侣插件（零外部 `npm` 依赖，纯 Node.js 18+ 原生模块）。

## 包含能力（v1.0.0）

- **哔哩哔哩完整后端**：扫码登录（及手动 Cookie 备选）、推荐 / 热门 / 排行 / 番剧 / 直播 / 搜索 / 收藏夹、视频详情与多 P 选集、热评/最新评论、XML 弹幕、HTTP Range 视频流与 DASH 纯音频流代理，以及自动探测本机 `ffmpeg` 的 1080P 零转码混流。
- **多平台聚合音源（直接对接小手机音乐 App）**：网易云、QQ 音乐、酷我、咪咕、B 站（共享收藏夹）、5sing、Jamendo，自带跨平台 VIP 自动换源兜底与音频流中转。
- **安全代理、防盗链与后端直连搜索**：防盗链图片中转、网页读取、服务端直连搜索（Bing / DuckDuckGo / Wikipedia）与不和酒馆 Basic 登录冲突的接口转发。
- **硬盘持久化、语音缓存落盘与自动快照**：付费生成的语音自动镜像落盘，清空浏览器缓存也能自动找回；突破 50MB 的大文件仓库与定时保留的硬盘快照。
- **免费伴侣语音（Edge-TTS）**：提供 OpenAI 兼容 `/tts/v1/audio/speech` 接口，直接对接小手机自定义语音接口。
- **长篇向量硬盘索引**：将长篇剧情向量索引落盘并由后端高速计算余弦相似度 Top-K。
- **书架在线书库与 OPDS 书源**：内置合法公版书库（Project Gutenberg、中文维基文库）以及通用 OPDS 1.2/2.0 目录解析与下载代理（可接 Calibre-Web、Komga、Kavita、NAS 自建书库等）。
- **面向未来的扩展底座**：命名空间硬盘持久化、SSE 实时事件流与生命周期托管定时器（供小红书等新站点、角色后台主动消息、手机推送通知与大/小游戏后端扩展）。

## 安装方式（二选一）

### 方式 A：Termux / 电脑命令行（推荐，后续支持小手机内一键更新）

进入你的 SillyTavern 根目录执行：

```bash
git clone https://github.com/hey8v0/ST-iPhonie-companion plugins/st-iphonie-companion
```

然后打开 `config.yaml`，把 `enableServerPlugins` 改为 `true`，重启 SillyTavern 即可。  
（也可以直接运行仓库里的 `bash plugins/st-iphonie-companion/install-termux.sh` 自动检测并修改 `config.yaml`。）

### 方式 B：手动移动文件夹（不敲命令）

把本文件夹整体复制到 `SillyTavern/plugins/st-iphonie-companion/`，打开 `config.yaml` 将 `enableServerPlugins: true`，重启 SillyTavern 即可。

### 方式 C：独立运行（无权修改酒馆 `plugins/` 目录时）

```bash
node standalone.mjs 3789
```

在小手机「设置 → 伴侣后端 → 独立地址」填入 `http://127.0.0.1:3789` 即可使用。

## 更新方式

安装好以后，打开小手机 **「设置 → 伴侣后端」** 点 **「一键更新后端」**：
- `git clone` 安装会自动拉取最新版；
- 手动移动文件夹安装会自动从本机更新后的 ST-iPhonie 扩展同步新版代码；
- 均**自动保留 `data/` 目录里的用户登录凭证与个人数据**，并支持原地热重载，大多数更新无需重启酒馆。

开发者 / 多 AI 协作请参阅 [ARCHITECTURE.md](ARCHITECTURE.md)。
