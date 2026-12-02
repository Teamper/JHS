// @ts-check

/** Wait for an operation whose failure is already owned by its initiating caller or service.
 * @param {PromiseLike<unknown> | null | undefined} operation
 */
export async function waitForSettlement(operation) {
    await Promise.allSettled([operation]);
}

/** Stop waiting for this consumer while continuing to observe the shared outcome.
 * @template T
 * @param {Promise<T>} operation @param {AbortSignal} signal @param {() => Error} abortError
 * @returns {Promise<T>} */
export function consumeUntilAbort(operation, signal, abortError) {
    return new Promise((resolve, reject) => {
        const release = () => signal.removeEventListener("abort", abort);
        const abort = () => { release(); reject(abortError()); };
        operation.then(value => { release(); resolve(value); }, error => { release(); reject(error); });
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
    });
}
