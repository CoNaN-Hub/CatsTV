/** Wait before retrying after a 429 / backoff hint; tests can stub `retryWait.delay`. */
export const retryWait = {
    delay(ms: number, signal?: AbortSignal) {
        signal?.throwIfAborted();
        if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve();
        return new Promise<void>((resolve, reject) => {
            const abort = () => {
                clearTimeout(timer);
                reject(signal?.reason);
            };
            const timer = setTimeout(() => {
                signal?.removeEventListener("abort", abort);
                resolve();
            }, ms);
            signal?.addEventListener("abort", abort, { once: true });
        });
    },
};

export function waitForRetryDelay(ms: number, signal?: AbortSignal) {
    return retryWait.delay(ms, signal);
}
