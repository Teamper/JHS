// @ts-check

// The DOM advertises only a routing ID. Never accept task data from page events
// or web storage: only this userscript can publish to its manager's value store.
const attribute = "data-jhs-115-owner";
const prefix = "JHS.115.handoff.";
const maxAgeMs = 10 * 60 * 1000;
const maxReceived = 128;
const ownerPattern = /^[a-f0-9-]{36}$/i;

/** @param {string} owner */
function itemPrefix(owner) {
    return `${prefix}${owner}.item.`;
}

/** @param {string} owner */
function notifyKey(owner) {
    return `${prefix}${owner}.notify`;
}

/** @param {string} value */
function isSafeAttemptId(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(value);
}

/** @param {any} win */
function createNonce(win) {
    if (win?.crypto?.randomUUID) return win.crypto.randomUUID();
    return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** @param {any} win @param {import("../../services/storage-service.js").StorageService | undefined} storage @param {(payload:any,movie:any)=>void} accept */
export function listenForVerification(win, storage, accept) {
    if (!storage?.listenValue || win !== win.top || !win.crypto?.randomUUID) return;
    const root = win.document.documentElement;
    const owner = win.crypto.randomUUID();
    const keyPrefix = itemPrefix(owner);
    const nKey = notifyKey(owner);
    const legacyKey = prefix + owner;
    const hasListValues = typeof storage.listValues === "function";
    const received = new Set();
    let active = true;
    let draining = false;
    let pendingDrain = false;
    /** @type {any[]} */
    const listeners = [];

    /** @param {unknown} raw @param {string} [expectedAttemptId] @param {boolean} [legacy] */
    const processRecord = (raw, expectedAttemptId, legacy = false) => {
        if (typeof raw !== "string") return;
        let data;
        try { data = JSON.parse(raw); } catch { return; }
        const { version, owner: recordOwner, createdAt, payload, movie, origin } = data ?? {};
        if (!legacy) {
            if (version !== 1 || recordOwner !== owner) return;
            if (typeof createdAt !== "number" || !Number.isFinite(createdAt) || Date.now() - createdAt > maxAgeMs || createdAt - Date.now() > maxAgeMs) return;
        }
        if (origin !== win.location.origin || !payload?.attemptId || !movie || payload.carNum !== movie.carNum) return;
        if (expectedAttemptId && payload.attemptId !== expectedAttemptId) return;
        if (received.has(payload.attemptId)) return;
        received.add(payload.attemptId);
        if (received.size > maxReceived) received.delete(received.values().next().value);
        accept(payload, movie);
    };

    const removeIfSame = (/** @type {string} */ key, /** @type {unknown} */ raw) => {
        try {
            if (!storage.getValue || storage.getValue(key) === raw) storage.removeValue(key);
        } catch { /* Ignore storage cleanup failures. */ }
    };

    const drain = () => {
        if (!active) return;
        if (draining) {
            pendingDrain = true;
            return;
        }
        draining = true;
        try {
            do {
                pendingDrain = false;
                if (hasListValues) {
                    /** @type {string[]} */
                    let keys = [];
                    try { keys = storage.listValues() || []; } catch { keys = []; }
                    const itemKeys = keys.filter((key) => typeof key === "string" && key.startsWith(keyPrefix)).sort();
                    for (const key of itemKeys) {
                        if (!active) break;
                        const attemptId = key.slice(keyPrefix.length);
                        let raw;
                        try { raw = storage.getValue?.(key); } catch { continue; }
                        try {
                            processRecord(raw, attemptId, false);
                        } finally {
                            if (typeof raw === "string") removeIfSame(key, raw);
                            else try { storage.removeValue(key); } catch { /* ignore */ }
                        }
                    }
                } else if (storage.getValue) {
                    let raw;
                    try { raw = storage.getValue(legacyKey); } catch { raw = undefined; }
                    if (typeof raw === "string") {
                        try { processRecord(raw, undefined, true); }
                        finally { removeIfSame(legacyKey, raw); }
                    }
                }
            } while (active && pendingDrain);
        } finally {
            draining = false;
        }
    };

    const cleanupResidual = () => {
        try { storage.removeValue(nKey); } catch { /* ignore */ }
        try { storage.removeValue(legacyKey); } catch { /* ignore */ }
        if (hasListValues) {
            try {
                const keys = storage.listValues() || [];
                for (const key of keys) {
                    if (typeof key === "string" && key.startsWith(keyPrefix)) {
                        try { storage.removeValue(key); } catch { /* ignore */ }
                    }
                }
            } catch { /* ignore */ }
        }
    };

    try {
        const notifyListener = storage.listenValue(hasListValues ? nKey : legacyKey, (name, _old, value) => {
            if (!active) return;
            if (hasListValues) {
                if (name !== nKey) return;
                drain();
                return;
            }
            if (name !== legacyKey || typeof value !== "string") return;
            try { processRecord(value, undefined, true); }
            finally { removeIfSame(legacyKey, value); }
        });
        if (notifyListener == null) return;
        listeners.push(notifyListener);
    } catch { return; }

    const onVisibilityChange = () => {
        if (active && win.document?.visibilityState === "visible") drain();
    };
    win.document?.addEventListener?.("visibilitychange", onVisibilityChange);

    root.setAttribute(attribute, owner);
    // Catch items written before the listener completed setup.
    drain();

    return () => {
        active = false;
        win.document?.removeEventListener?.("visibilitychange", onVisibilityChange);
        if (root.getAttribute(attribute) === owner) root.removeAttribute(attribute);
        for (const listener of listeners) storage.unlistenValue(listener);
        cleanupResidual();
    };
}

/** @param {any} win @param {import("../../services/storage-service.js").StorageService | undefined} storage @param {any} payload @param {any} movie */
export function handoffVerification(win, storage, payload, movie) {
    if (!storage?.setValue || !win?.top || win === win.top || !movie?.carNum || !isSafeAttemptId(payload?.attemptId)) return false;
    try {
        const owner = win.top.document.documentElement.getAttribute(attribute);
        if (!owner || !ownerPattern.test(owner)) return false;
        const fields = ["carNum", "movieId", "title", "actress", "names", "publishTime", "source", "detailUrl", "surface", "cover"];
        const record = Object.fromEntries(fields.filter(field => typeof movie[field] === "string").map(field => [field, movie[field]]));
        const envelope = JSON.stringify({
            version: 1,
            origin: win.top.location.origin,
            owner,
            createdAt: Date.now(),
            payload,
            movie: record,
        });
        // Always support legacy fallback if receiver doesn't have listValues.
        if (typeof storage.listValues === "function") {
            storage.setValue(`${itemPrefix(owner)}${payload.attemptId}`, envelope);
            storage.setValue(notifyKey(owner), createNonce(win));
        } else {
            storage.setValue(prefix + owner, envelope);
        }
        return true;
    } catch { return false; }
}
