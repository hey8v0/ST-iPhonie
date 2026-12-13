// Do not coerce arbitrary provider objects, reasoning parts or tool calls into answers.
export function modelAnswer(data, {chunk = false} = {}) {
    const choice = data?.choices?.[0];
    const message = choice?.message || choice?.delta || data;
    const part = message?.content ?? choice?.text ?? data?.text ?? data;
    if (data?.error) throw new Error('模型接口返回错误。');
    if (message?.refusal) throw Object.assign(new Error('模型拒绝了这次请求。'), {code:'refusal'});
    let answer;
    if (typeof part === 'string') answer = part;
    else if (Array.isArray(part)) answer = part.map(p => {
        if (typeof p === 'string') return p;
        if (p?.thought || /reasoning|thinking/.test(p?.type || '')) return '';
        if ((!p?.type || ['text','output_text'].includes(p.type)) && typeof p?.text === 'string') return p.text;
        throw Object.assign(new Error('无法识别模型返回的内容分段。'), {code:'unsupported_response'});
    }).join('');
    else if (part && typeof part === 'object' && ['cards','retired','merge','reflection','reflectionEvidence','revived','conflicts','resolveConflicts','noChange'].some(k => Object.hasOwn(part,k))) answer = JSON.stringify(part);
    else if (message?.content == null && (choice || message?.reasoning_content || data?.usage || data == null)) answer = '';
    else throw Object.assign(new Error('无法识别模型响应结构。'), {code:'unsupported_response'});
    if (!chunk && !answer.trim()) {
        const thought = !!(message?.reasoning_content || message?.reasoning || part?.some?.(p => p?.thought || /reasoning|thinking/.test(p?.type)));
        throw Object.assign(new Error(thought ? '模型只返回了思考，没有最终回答。' : '模型没有返回可用内容。'), {code:thought ? 'reasoning_only' : 'empty_response'});
    }
    return answer;
}

export function noteResponse(trace, data) {
    const usage = data?.usage, reason = data?.choices?.[0]?.finish_reason;
    if (reason) trace.finish = reason;
    if (data?.model) trace.model = data.model;
    if (usage) trace.tokens = {input: usage.prompt_tokens ?? usage.input_tokens ?? null,
        output: usage.completion_tokens ?? usage.output_tokens ?? null,
        reasoning: usage.completion_tokens_details?.reasoning_tokens ?? usage.reasoning_tokens ?? null};
}
