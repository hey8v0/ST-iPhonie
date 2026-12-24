export const DEFAULT_INJECTION_DEPTH = 999;

export function normalizeInjectionDepth(value, fallback = DEFAULT_INJECTION_DEPTH) {
    if (value !== '' && value !== null && value !== undefined && typeof value !== 'boolean') {
        const parsed = Number(typeof value === 'string' ? value.trim() : value);
        if (typeof value === 'string' && !value.trim()) {
            // Treat whitespace-only strings as unset so they fall back to engine default.
        } else if (Number.isFinite(parsed) && parsed >= 0) {
            return Math.round(parsed);
        }
    }
    const fb = Number(fallback);
    return Number.isFinite(fb) && fb >= 0 ? Math.round(fb) : DEFAULT_INJECTION_DEPTH;
}

export function normalizeLineEndings(value) {
    return String(value || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

const PRIOR_BUILTIN_TEMPLATES = [
    `【剧情剪辑台：长期剧情记忆】
以下内容是已经压缩整理过的剧情记忆。请把它当作已发生事实与长期线索参考，不要复述给用户，也不要替代当前回合正文。

{{memory}}`,
    `【剧情剪辑台：长期剧情记忆】
以下内容是已经压缩整理过的剧情记忆。请把它当作已发生事实与长期线索参考，不要复述给用户，也不要替代当前回合正文。

{{memory}}
【剧情剪辑台：长期剧情记忆结束】`,
    `【剧情剪辑台：长期剧情记忆】
以下为截至当前的剧情记录。历史片段仅保留当时的情境，不替代当前场景状态；人物可依自身所知自然回应，无需逐条复述。

{{memory}}
【剧情剪辑台：长期剧情记忆结束】`,
];

function normalizeTemplateForMatch(value) {
    return normalizeLineEndings(value || '')
        .split('\n')
        .map(line => line.trim())
        .join('\n')
        .trim();
}

export function migrateBuiltInInjectionDefaults(injection, legacyTemplate, nextTemplate, options = {}) {
    if (!injection || typeof injection !== 'object') return false;
    const currentTemplate = normalizeTemplateForMatch(injection.template || '');
    const recognizedList = Array.isArray(legacyTemplate) ? legacyTemplate : [legacyTemplate, ...PRIOR_BUILTIN_TEMPLATES];
    const recognizedSet = new Set(recognizedList.map(normalizeTemplateForMatch).filter(Boolean));
    if (!recognizedSet.size || !recognizedSet.has(currentTemplate)) return false;
    const legacyDepth = Number(options.legacyDepth ?? 4);
    const nextDepth = Number(options.nextDepth ?? 999);
    injection.template = String(nextTemplate || legacyTemplate);
    if (Number(injection.depth ?? legacyDepth) === legacyDepth) injection.depth = nextDepth;
    if (injection.enabled === undefined) injection.enabled = true;
    return true;
}

export function stripLeadingText(value, prefix) {
    let text = normalizeLineEndings(value).trim();
    const normalizedPrefix = normalizeLineEndings(prefix).trim();
    if (!normalizedPrefix) {
        return text;
    }

    while (text.startsWith(normalizedPrefix)) {
        text = text.slice(normalizedPrefix.length).trim();
    }
    return text;
}

export function stripTrailingText(value, suffix) {
    let text = normalizeLineEndings(value).trim();
    const normalizedSuffix = normalizeLineEndings(suffix).trim();
    if (!normalizedSuffix) {
        return text;
    }

    while (text.endsWith(normalizedSuffix)) {
        text = text.slice(0, -normalizedSuffix.length).trim();
    }
    return text;
}

export function normalizeInjectionMemoryBody(value, template = '', fallbackTemplate = '') {
    let text = normalizeLineEndings(value).trim();
    if (!text) {
        return '';
    }

    const templates = [...new Set([template, fallbackTemplate]
        .map(item => normalizeLineEndings(item || ''))
        .filter(Boolean))];
    for (const currentTemplate of templates) {
        if (currentTemplate.includes('{{memory}}')) {
            const [prefix, ...rest] = currentTemplate.split('{{memory}}');
            text = stripLeadingText(text, prefix);
            text = stripTrailingText(text, rest.join('{{memory}}'));
        } else {
            text = stripLeadingText(text, currentTemplate);
        }
    }

    return text.trim();
}

export function renderInjectionTemplate(value, template = '', fallbackTemplate = '') {
    const activeTemplate = String(template || fallbackTemplate);
    const memory = normalizeInjectionMemoryBody(value, activeTemplate, fallbackTemplate);
    if (!memory) {
        return '';
    }
    return activeTemplate.includes('{{memory}}')
        ? activeTemplate.replaceAll('{{memory}}', memory).trim()
        : `${activeTemplate.trim()}\n\n${memory}`.trim();
}
