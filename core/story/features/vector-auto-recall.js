// The host awaits this interceptor after the current input enters the chat and
// before extension prompts are assembled. Quiet subrequests must not recurse.
export function createVectorAutoRecall({ getState, retrieve, clear, cancelRecall, syncInjection, saveState,
    refresh = () => {}, isSameSaveState = (expected, current) => expected === current,
    timeoutMs = 25000, setTimer = setTimeout, clearTimer = clearTimeout }) {
    let active = null, bindings = [];
    function cancel() {
        const previous = active; active = null;
        previous?.controller.abort();
        cancelRecall();
    }
    async function intercept(_chat, _contextSize, _abort, type = 'normal', extra = null) {
        if (!['normal', 'regenerate', 'swipe', 'continue', ''].includes(type)) return;
        cancel();
        const state = getState();
        if (!state.vectorMemory?.enabled || state.vectorMemory.autoRecall === false || state.injection?.enabled === false) {
            clear('', state, { clearCache: true }); syncInjection(); return;
        }
        const run = { state, controller: new AbortController(), ownsRecall: () => true };
        let phase = '准备检索';
        const options = {
            coreChat: _chat, contextSize: _contextSize, generationType: type, automatic: true,
            ...(extra && extra.excludeResolved ? { excludeResolved: true, excludeMessageId: extra.excludeMessageId ?? null } : {}),
            deadline: Date.now() + timeoutMs - Math.min(1500, timeoutMs / 5),
            onPhase: name => { phase = name; },
            onStart: owns => { run.ownsRecall = owns; },
        };
        active = run;
        const current = () => active === run && isSameSaveState(state, getState()) && run.ownsRecall();
        clear('', state, { preserveDisplay: true }); syncInjection();
        let timer, aborted;
        try {
            const stopped = new Promise((_, reject) => {
                aborted = () => reject(new Error('cancelled'));
                run.controller.signal.addEventListener('abort', aborted, { once: true });
                timer = setTimer(() => reject(new Error('timeout')), timeoutMs);
            });
            await Promise.race([retrieve('', state, { ...options, signal: run.controller.signal }), stopped]);
        } catch (error) {
            if (!current() || run.controller.signal.aborted) return;
            clearTimer(timer);
            const reason = `${phase}${error?.message === 'timeout' ? '超时' : '未完成'}`;
            const previous = run.controller;
            previous.signal.removeEventListener('abort', aborted);
            previous.abort();
            // A second, bounded pass can only use this chat's current text and local fact graph.
            run.controller = new AbortController();
            try {
                const stopLocal = new Promise((_, reject) => {
                    aborted = () => reject(new Error('cancelled'));
                    run.controller.signal.addEventListener('abort', aborted, { once: true });
                    timer = setTimer(() => reject(new Error('timeout')), 2000);
                });
                await Promise.race([retrieve('', getState() || state, {
                    ...options, signal: run.controller.signal, localOnly: true, fallbackReason: reason,
                }), stopLocal]);
            } catch {
                if (current()) clear(`${reason}，本地检索也未完成，本轮未带入旧记忆。`, getState() || state);
                run.controller.abort();
            }
        } finally {
            clearTimer(timer);
            run.controller.signal.removeEventListener('abort', aborted);
            if (current()) {
                syncInjection(); refresh(); saveState();
            }
            if (active === run) active = null;
        }
    }
    function dispose() {
        cancel();
        for (const [bus, event, handler] of bindings) (bus.removeListener || bus.off)?.call(bus, event, handler);
        bindings = [];
    }
    function bind(bus, types) {
        dispose();
        for (const event of [types.CHAT_CHANGED, types.GENERATION_STOPPED].filter(Boolean)) {
            bus.on(event, cancel); bindings.push([bus, event, cancel]);
        }
    }
    return { intercept, cancel, bind, dispose };
}
