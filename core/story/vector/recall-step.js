// Reserve time for selection and prompt assembly. Some host providers ignore abort,
// so the caller must be able to stop waiting independently of the request.
export async function recallStep(options, name, limit, work) {
    const { signal, automatic, deadline, onPhase } = options;
    if (signal?.aborted) throw new Error('cancelled');
    if (!automatic) return work(signal);
    onPhase?.(name);
    const ms = Math.min(limit, (deadline ?? Infinity) - Date.now());
    const timeout = () => Object.assign(new Error(name + '超时'), { recallTimeout: true });
    if (ms <= 0) throw timeout();
    const child = new AbortController();
    let timer, cancel;
    try {
        const stopped = new Promise((_, reject) => {
            cancel = () => { reject(new Error('cancelled')); child.abort(); };
            signal?.addEventListener('abort', cancel, { once: true });
            timer = setTimeout(() => { reject(timeout()); child.abort(); }, ms);
        });
        return await Promise.race([work(child.signal), stopped]);
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
    }
}
