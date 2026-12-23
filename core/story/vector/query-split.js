/**
 * What to search for in one round, without asking a model. Pure.
 * A query made of many messages is a blur: a short line that reaches back drowns in what surrounds it, and the term
 * list runs out before it gets to the newest message. So the latest user messages are searched one by one, long ones
 * sentence by sentence as well; older consecutive user turns and prior replies carry decayed weight so routine
 * earlier actions never overwhelm the user's current question.
 */
import { scrubLexicalNoise } from './bm25-index.js';

export const contextQueryWeight = 0.5;
export const earlierUserQueryWeight = 0.35;

const sentenceEnd = /[。！？!?；;…\n]+/;
const outerMarks = /^[\s*_~“”"'‘’「」『』（）()【】《》—-]+|[\s*_~“”"'‘’「」『』（）()【】《》—-]+$/gu;
const meaningful = text => String(text || '').replace(/[\s\p{P}\p{S}]/gu, '');

// The latest run of user messages, and the rest. A reply written after them (continue, swipe) does not hide them.
export function latestUserLines(messages = [], { maxUserMessages = 3 } = {}) {
    const list = messages.filter(message => String(message?.text || '').trim());
    let end = list.length - 1;
    while (end >= 0 && !list[end].isUser) end--;
    if (end < 0) return { lines: [], before: list.map(message => String(message.text)) };
    let start = end;
    while (start > 0 && list[start - 1].isUser && end - start + 1 < maxUserMessages) start--;
    return { lines: list.slice(start, end + 1).map(message => String(message.text)),
        before: [...list.slice(0, start), ...list.slice(end + 1)].map(message => String(message.text)) };
}

// `messages`: [{ isUser, text }] in chat order, cleaned of tags. Returns [{ text, weight }], the newest line first.
export function splitRecallQueries(messages = [], { maxQueries = 6, maxQueryChars = 300, contextChars = 600, minSentenceChars = 4, maxUserMessages = 3 } = {}) {
    const list = messages.filter(message => String(message?.text || '').trim());
    let end = list.length - 1;
    while (end >= 0 && !list[end].isUser) end--;
    let start = end;
    while (start > 0 && list[start - 1].isUser && end - start + 1 < maxUserMessages) start--;
    const seen = new Set(), entries = [];
    const add = (text, weight) => {
        const clean = scrubLexicalNoise(String(text || '').trim()).trim();
        const key = meaningful(clean);
        if (!key || seen.has(key)) return;
        seen.add(key);
        entries.push({ text: clean, weight });
    };
    for (let index = end; index >= start && end >= 0; index--) {
        const isNewestUser = index === end;
        const msgWeight = isNewestUser ? 1 : earlierUserQueryWeight;
        // Keep individual sub-sentences below the full user turn (1.0) so a decoy matching only ONE half of a
        // 2-part question never outranks a true floor answering the full question, while distinct multi-event
        // sub-clauses still easily clear recall thresholds (>= 0.45).
        const sentWeight = isNewestUser ? 0.74 : earlierUserQueryWeight;
        const text = scrubLexicalNoise(String(list[index].text).trim()).trim();
        if (meaningful(text).length >= 2) add(text.slice(0, maxQueryChars), msgWeight);
        const sentences = text.split(sentenceEnd).map(part => part.replace(outerMarks, '')).filter(part => meaningful(part).length >= minSentenceChars);
        // Also split coordinated dual-event clauses ("A开启方式，以及B落到谁手里？") so neither event dilutes the other.
        const expanded = [];
        for (const sent of sentences) {
            expanded.push(sent);
            const parts = sent.split(/[，,]\s*(?:以及|还有|另外)\s*/).map(p => p.replace(outerMarks, '').trim()).filter(p => meaningful(p).length >= 5);
            if (parts.length >= 2) {
                for (const p of parts) expanded.push(p);
            }
        }
        // The end of a message is nearest to what is being asked.
        for (const sentence of expanded.reverse().slice(0, maxQueries)) add(sentence.slice(0, maxQueryChars), sentWeight);
    }
    // What came just before: the reply and the message in front of it, or a reply written after the user's line.
    const around = [...list.slice(end + 1), ...list.slice(Math.max(0, start - 2), Math.max(0, start))];
    const newestUserText = end >= 0 ? scrubLexicalNoise(String(list[end].text).trim()).trim() : '';
    const newestMeaningfulLen = meaningful(newestUserText).length;
    const isShortFollowUpQuestion = Boolean(
        newestUserText
        && /[?？]$/.test(newestUserText)
        && (newestMeaningfulLen <= 9
            || (newestMeaningfulLen <= 14 && /(?:里面|内侧|背面|多久|多长|什么时候|这株|这枚|这个|那株|那枚|那个|它|他|她|当时|为什么|为何|刻|写)/.test(newestUserText))),
    );
    // When the user asks a short anaphoric/implicit question ("你准备了多久？", "里面刻的是什么？",
    // "这株是什么时候种的？", "当时为什么要种它？"), keep the immediately preceding assistant turn crisp
    // rather than mashing an unrelated earlier turn into one diluted blob; if the immediate assistant turn
    // is itself a short waiting/reaction cue ("她抬起头，仍然等着你的回应。"), reach back up to 4 turns
    // for the nearest substantive scene turn (without crossing a pure daily-routine boundary).
    const immediateAssist = start > 0 && !list[start - 1].isUser
        ? scrubLexicalNoise(String(list[start - 1].text || '').trim()).trim()
        : '';
    const shortWaitOrReactionRe = /^(?:[我她他])?(?:抬头|抬起头|低头|低下头|看着|望着|盯着|笑了笑|点点头|摇摇头|沉默|没有说话|轻轻|默默|静静|笨蛋|傻瓜|……)[\u4e00-\u9fff，,、。…\s]{0,24}$/;
    const dailyBoundaryRe = /(?:早安|早上好|晚安|晚饭|午饭|早饭|睡得还好|天气不错|天气真好|喝茶|散步)/;
    let sceneBridgeLine = '';
    if (isShortFollowUpQuestion && start > 0) {
        if (immediateAssist && !shortWaitOrReactionRe.test(immediateAssist) && !dailyBoundaryRe.test(immediateAssist) && meaningful(immediateAssist).length >= 6) {
            sceneBridgeLine = immediateAssist;
        }
        // If immediate assistant turn was a short waiting/action cue (or lacked a concrete object), look 1-3 turns earlier
        // for the nearest non-question substantive assistant/scene turn.
        const looksSubstantive = txt => meaningful(txt).length >= 8 && !shortWaitOrReactionRe.test(txt) && !dailyBoundaryRe.test(txt) && !/[?？]$/.test(txt);
        if (!sceneBridgeLine || meaningful(sceneBridgeLine).length <= 14) {
            for (let k = start - 2; k >= Math.max(0, start - 4); k--) {
                const candidate = scrubLexicalNoise(String(list[k]?.text || '').trim()).trim();
                if (!candidate) continue;
                if (dailyBoundaryRe.test(candidate)) break;
                if (looksSubstantive(candidate)) {
                    if (!sceneBridgeLine) sceneBridgeLine = candidate;
                    else if (candidate !== sceneBridgeLine && !list[k].isUser) {
                        sceneBridgeLine = `${sceneBridgeLine}\n${candidate}`;
                    }
                    break;
                }
            }
        }
    }
    const contextText = scrubLexicalNoise(
        (end >= 0 ? around : list.slice(-2)).map(message => String(message.text).trim()).join('\n'),
    ).slice(-contextChars).trim();
    const reserveSlots = (sceneBridgeLine ? 1 : 0) + (contextText ? 1 : 0);
    const queries = entries.slice(0, Math.max(1, maxQueries - reserveSlots));
    if (sceneBridgeLine) {
        const bridged = `${sceneBridgeLine.slice(0, 140)} ${newestUserText}`.trim().slice(0, maxQueryChars);
        const bk = meaningful(bridged);
        if (bk && !seen.has(bk)) {
            seen.add(bk);
            queries.push({ text: bridged, weight: 0.78 });
        }
    }
    if (contextText && !seen.has(meaningful(contextText))) {
        queries.push({ text: contextText, weight: queries.length ? contextQueryWeight : 1 });
    }
    return queries;
}
