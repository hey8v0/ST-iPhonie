// Context X-Ray prompt / world-info / settings capture controller for staging/extension/index.js.
import { buildContextXray, normalizeWorldInfoEntries } from './core/context-xray.js';

export function createContextCapture({ context, promptTitles, getStoryHost }) {
    let lastContextCapture = null;

    function clear() {
        lastContextCapture = null;
    }

    function getLastCapture() {
        return lastContextCapture;
    }

    function captureWorldInfo(payload) {
        const entries = normalizeWorldInfoEntries(payload);
        const cur = lastContextCapture || { at: 0, raw: null, worldInfo: [], model: '', maxContext: 0 };
        lastContextCapture = { ...cur, worldInfo: entries, wiAt: Date.now() };
    }

    function captureMainPrompt(payload) {
        if (!payload || payload.dryRun) return;
        const raw = Array.isArray(payload)
            ? payload
            : Array.isArray(payload.chat)
                ? payload.chat
                : Array.isArray(payload.messages)
                    ? payload.messages
                    : typeof payload.prompt === 'string'
                        ? payload.prompt
                        : typeof payload === 'string'
                            ? payload
                            : null;
        if (!raw || (Array.isArray(raw) && !raw.length) || (typeof raw === 'string' && !raw.trim())) return;
        const cur = lastContextCapture || {};
        const freshWi = cur.wiAt && Date.now() - cur.wiAt < 15000 ? cur.worldInfo || [] : [];
        lastContextCapture = {
            at: Date.now(),
            raw: structuredClone(raw),
            worldInfo: freshWi,
            wiAt: cur.wiAt || 0,
            model: String(payload.model || cur.model || ''),
            maxContext: Number(payload.max_context || payload.maxContext || cur.maxContext || 0),
        };
    }

    function captureMainSettings(payload) {
        if (!payload || payload.type === 'quiet') return;
        const cur = lastContextCapture || { at: 0, raw: null, worldInfo: [] };
        lastContextCapture = {
            ...cur,
            model: String(payload.model || cur.model || ''),
            maxContext: Number(payload.max_context || payload.maxContext || cur.maxContext || 0),
        };
    }

    function collectPhonePrompts() {
        const ctx = context(), ext = ctx?.extensionPrompts || {};
        const out = [];
        for (const [key, entry] of Object.entries(ext)) {
            if (!key.startsWith('sttts.entry.') && key !== 'stTtsBiliWatch') continue;
            const text = String(entry?.value || '').trim();
            if (!text) continue;
            const title = promptTitles.get(key) || '';
            out.push(title ? { key, text, title } : { key, text });
        }
        return out;
    }

    function inspectContextXray() {
        const ctx = context(), ch = ctx?.characters?.[ctx?.characterId] || null;
        const story = getStoryHost();
        const storyInfo = story?.current?.()?.getXraySources?.() || {
            storyActivated: Boolean(story?.isActivated?.()),
            storySources: null,
            sendTrim: null,
            maxContext: 0,
            capturedLastPrompt: null,
        };
        const rawPrompts = ctx?.itemizedPrompts;
        const lastEntry = Array.isArray(rawPrompts) && rawPrompts.length ? rawPrompts.at(-1) : null;
        const capturedRaw = lastContextCapture?.raw ?? storyInfo.capturedLastPrompt?.raw ?? null;
        const itemizedRaw = lastEntry?.rawPrompt ?? lastEntry?.prompt ?? lastEntry?.messages ?? null;
        const raw = capturedRaw ?? itemizedRaw ?? null;
        const captureSource = capturedRaw ? 'captured' : (itemizedRaw ? 'itemized' : 'none');
        const maxCtx = lastContextCapture?.maxContext || storyInfo.maxContext || Number(ctx?.maxContext || ctx?.chatCompletionSettings?.openai_max_context || 0);
        return buildContextXray({
            rawPrompt: raw,
            capturedAt: lastContextCapture?.at || storyInfo.capturedLastPrompt?.at || 0,
            captureSource,
            model: lastContextCapture?.model || String(ctx?.chatCompletionSettings?.openai_model || ''),
            maxContext: maxCtx,
            worldInfoEntries: lastContextCapture?.worldInfo || [],
            storyActivated: storyInfo.storyActivated,
            storySources: storyInfo.storySources,
            sendTrim: storyInfo.sendTrim,
            phonePrompts: collectPhonePrompts(),
            chat: Array.isArray(ctx?.chat) ? ctx.chat : [],
            characterName: String(ch?.name || ctx?.name2 || ''),
            characterDescription: String(ch?.description || ch?.data?.description || ''),
            userName: String(ctx?.name1 || ''),
        });
    }

    return {
        clear,
        getLastCapture,
        captureWorldInfo,
        captureMainPrompt,
        captureMainSettings,
        collectPhonePrompts,
        inspectContextXray,
    };
}
