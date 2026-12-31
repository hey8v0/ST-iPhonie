// 伴侣后端通信与网页浏览/搜索 in the backend (core/backend.js).
// Methods of TTSBackend kept in a dedicated module (installCompanion puts them on its prototype).
import { GO_MUSIC } from './go-music.js';
import {
    normalizeCompanion, companionBase, companionEndpoint, companionMusicBase,
    isSameOriginCompanion, COMPANION_MUSIC_SOURCE_ID, COMPANION_MUSIC_PLATFORMS,
} from './companion.js';
import { publicWebUrl } from './web-share.js';

const clone = value => structuredClone(value);
let _webClient = null;
const loadWebClient = () => (_webClient ||= import('./web-client.js'));

class CompanionMethods {
    /** Read a public page with the connected companion, falling back to the built-in reader. */
    async visitWeb(url, options = {}) {
        this.assertOpen();
        const target = publicWebUrl(url, { publicOnly: true });
        if (!target) throw Error('只能读取公开的 HTTP / HTTPS 网页地址');
        const { signal, timeoutMs } = options;
        let doc;
        if (this.companionState?.connected && this.companionState.capabilities?.includes('proxy.fetch')) {
            try {
                const res = await this.companionRequest('/proxy/fetch', {
                    method: 'POST', body: { url: target.href }, timeoutMs: timeoutMs || 14000, signal,
                });
                const finalUrl = publicWebUrl(res?.finalUrl || target.href, { publicOnly: true });
                if (finalUrl && res?.ok !== false && res?.text?.trim()) {
                    const { parseWebDocument } = await loadWebClient();
                    doc = parseWebDocument(res.text, finalUrl.href);
                }
            } catch (err) {
                if (signal?.aborted) throw err;
            }
        }
        if (signal?.aborted) throw Error('已取消加载');
        if (!doc) {
            const { fetchWebHtml, parseWebDocument } = await loadWebClient();
            const html = await fetchWebHtml(target.href, { fetch: this.webFetch, tavernHeaders: this.tavernHeaders, signal, timeoutMs });
            doc = parseWebDocument(html, target.href);
        }
        if (options?.withTranscript && doc.media?.kind === 'youtube') {
            const { fetchVideoTranscript } = await loadWebClient();
            doc.captions = await fetchVideoTranscript(doc.media.videoId, { fetch: this.webFetch, tavernHeaders: this.tavernHeaders, signal: options?.signal });
        }
        return doc;
    }
    async searchWeb(query, options = {}) {
        this.assertOpen();
        const pref = this.settings.chat?.webSearch?.provider || 'auto';
        const provider = options?.provider || pref;
        if (provider === 'auto' && this.companionState?.connected && this.companionState.capabilities?.includes('proxy.search')) {
            try {
                const res = await this.companionRequest('/proxy/search', { params: { q: query }, timeoutMs: options?.timeoutMs || 12000 });
                if (Array.isArray(res?.results) && res.results.length) {
                    return { query: String(res.query || query), source: String(res.source || '伴侣搜索'), results: res.results };
                }
            } catch { /* fallback to built-in search */ }
        }
        const { searchWeb } = await loadWebClient();
        return searchWeb(query, { fetch: this.webFetch, tavernHeaders: this.tavernHeaders, provider, braveKey: this.braveKey, signal: options?.signal, timeoutMs: options?.timeoutMs });
    }
    async webAsset(url, options = {}) {
        this.assertOpen();
        const { fetchWebAsset } = await loadWebClient();
        const blob = await fetchWebAsset(url, { fetch: this.webFetch, tavernHeaders: this.tavernHeaders, signal: options?.signal });
        if (blob) return blob;
        if (this.companionState?.connected && this.companionState.capabilities?.includes('proxy.image')) {
            try {
                const cfg = this.settings.companion;
                const target = companionEndpoint(cfg, '/proxy/image', { url });
                const res = await this.webFetch(target, {
                    credentials: isSameOriginCompanion(cfg) ? 'same-origin' : 'omit',
                    headers: this.companionHeaders(cfg),
                    signal: options?.signal,
                });
                if (res.ok) {
                    const type = (res.headers?.get?.('content-type') || '').toLowerCase();
                    if (type.startsWith('image/')) return await res.blob();
                }
            } catch { /* fallback exhausted */ }
        }
        return null;
    }
    saveCompanion(patch) {
        this.assertOpen();
        const prevUrl = this.settings.companion?.url || '';
        const next = this.getState();
        next.companion = normalizeCompanion({ ...next.companion, ...(patch && typeof patch === 'object' ? patch : {}) });
        if (next.companion.url !== prevUrl) this.companionState = null;
        this.save(next);
        this.emit('companion', { settings: true });
        return clone(next.companion);
    }
    companionHeaders(cfg = this.settings.companion) {
        const same = isSameOriginCompanion(cfg);
        return {
            ...(same ? this.tavernHeaders() : {}),
            ...(!same && this.companionToken ? { 'X-Companion-Token': this.companionToken } : {}),
        };
    }
    async companionHealth({ force = false, timeoutMs = 4500 } = {}) {
        this.assertOpen();
        if (!force && this.companionState && Date.now() - this.companionState.checkedAt < 15000) {
            return clone(this.companionState);
        }
        const cfg = this.settings.companion;
        const base = companionBase(cfg);
        const same = isSameOriginCompanion(cfg);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(Error('连接伴侣后端超时')), timeoutMs);
        try {
            const res = await this.webFetch(companionEndpoint(cfg, '/health'), {
                credentials: same ? 'same-origin' : 'omit',
                headers: this.companionHeaders(cfg),
                signal: controller.signal,
            });
            const text = await res.text();
            let json = null;
            try { json = JSON.parse(text); } catch { /* HTML 404 or non-JSON */ }
            if (res.ok && json?.ok && json.id === 'st-iphonie-companion') {
                this.companionState = {
                    connected: true,
                    base,
                    checkedAt: Date.now(),
                    version: String(json.version || '1.0.0'),
                    protocolVersion: Number(json.protocolVersion || 1),
                    node: String(json.node || ''),
                    capabilities: Array.isArray(json.capabilities) ? json.capabilities : [],
                    modules: Array.isArray(json.modules) ? json.modules : [],
                    update: json.update || null,
                    authRequired: false,
                    error: '',
                };
            } else {
                const authRequired = res.status === 401 || json?.authRequired === true;
                this.companionState = {
                    connected: false,
                    base,
                    checkedAt: Date.now(),
                    version: '',
                    protocolVersion: 0,
                    node: '',
                    capabilities: [],
                    modules: [],
                    update: null,
                    authRequired,
                    error: authRequired
                        ? (json?.error || '独立伴侣后端需要访问令牌，请在下方「高级：独立后端地址 → 独立访问令牌」填写后重新检测')
                        : res.status === 404
                            ? '未检测到伴侣后端（请确认已放入 plugins/st-iphonie-companion 并开启 enableServerPlugins: true 后重启酒馆）'
                            : (json?.error || `伴侣后端响应异常（HTTP ${res.status}）`),
                };
            }
        } catch (err) {
            this.companionState = {
                connected: false,
                base,
                checkedAt: Date.now(),
                version: '',
                protocolVersion: 0,
                node: '',
                capabilities: [],
                modules: [],
                update: null,
                authRequired: false,
                error: err?.message || '无法连接伴侣后端',
            };
        } finally {
            clearTimeout(timer);
        }
        this.emit('companion', { health: true });
        return clone(this.companionState);
    }
    async companionRequest(routePath, { method = 'GET', params = null, body = undefined, timeoutMs = 18000, responseType = 'json', signal } = {}) {
        this.assertOpen();
        const cfg = this.settings.companion;
        const same = isSameOriginCompanion(cfg);
        const url = companionEndpoint(cfg, routePath, params);
        const headers = this.companionHeaders(cfg);
        const init = {
            method: String(method || 'GET').toUpperCase(),
            credentials: same ? 'same-origin' : 'omit',
            headers,
        };
        if (body !== undefined && init.method !== 'GET' && init.method !== 'HEAD') {
            headers['Content-Type'] = 'application/json';
            init.body = typeof body === 'string' ? body : JSON.stringify(body);
        }
        const controller = new AbortController();
        const cancel = () => controller.abort(Error('已取消加载'));
        if (signal?.aborted) throw Error('已取消加载');
        signal?.addEventListener?.('abort', cancel, { once: true });
        const timer = setTimeout(() => controller.abort(Error('请求伴侣后端超时')), timeoutMs);
        init.signal = controller.signal;
        try {
            const res = await this.webFetch(url, init);
            if (!res.ok) {
                const raw = await res.text().catch(() => '');
                let json = null;
                try { json = JSON.parse(raw); } catch { /* non-json */ }
                const fallback404 = this.companionState?.connected
                    ? `当前伴侣后端（v${this.companionState.version || '旧版'}）暂不支持该接口，请到「设置 → 伴侣后端」一键更新，若刚更新过请重启一次酒馆`
                    : '伴侣后端未安装或版本过旧，请先安装/更新伴侣后端';
                throw Error(json?.error || json?.msg || (res.status === 404 ? fallback404 : `伴侣后端错误（HTTP ${res.status}）`));
            }
            if (responseType === 'blob') return await res.blob();
            const raw = await res.text();
            let json = null;
            try { json = JSON.parse(raw); } catch { /* non-json */ }
            if (!json) throw Error('伴侣后端返回了非 JSON 响应');
            return json;
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener?.('abort', cancel);
        }
    }
    async companionUpdate({ action = 'update', prefer = 'auto' } = {}) {
        this.assertOpen();
        const res = action === 'reload'
            ? await this.companionRequest('/system/reload', { method: 'POST', timeoutMs: 15000 })
            : await this.companionRequest('/system/update', { method: 'POST', body: { prefer }, timeoutMs: 40000 });
        await this.companionHealth({ force: true });
        return res;
    }
    companionEnableMusic(enable = true) {
        this.assertOpen();
        const base = companionMusicBase(this.settings.companion);
        const sources = clone(this.settings.music.sources || []);
        const idx = sources.findIndex(s => s.id === COMPANION_MUSIC_SOURCE_ID);
        if (!enable) {
            if (idx >= 0) sources[idx].enabled = false;
            return this.saveMusic({ sources });
        }
        const entry = {
            id: COMPANION_MUSIC_SOURCE_ID,
            name: '伴侣多平台音源',
            kind: GO_MUSIC,
            enabled: true,
            base,
            platforms: [...COMPANION_MUSIC_PLATFORMS],
        };
        if (idx >= 0) sources[idx] = { ...sources[idx], ...entry };
        else sources.unshift(entry);
        return this.saveMusic({ sources });
    }
}

export function installCompanion(Backend) {
    for (const key of Object.getOwnPropertyNames(CompanionMethods.prototype)) {
        if (key === 'constructor') continue;
        Object.defineProperty(Backend.prototype, key, Object.getOwnPropertyDescriptor(CompanionMethods.prototype, key));
    }
}
