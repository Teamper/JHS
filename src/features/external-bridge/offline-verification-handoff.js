// @ts-check

// The DOM advertises only a routing ID. Never accept task data from page events
// or web storage: only this userscript can publish to its manager's value store.
const attribute = "data-jhs-115-owner";
const prefix = "JHS.115.handoff.";

/** @param {any} win @param {import("../../services/storage-service.js").StorageService | undefined} storage @param {(payload:any,movie:any)=>void} accept */
export function listenForVerification(win, storage, accept) {
    if (!storage?.listenValue || win !== win.top || !win.crypto?.randomUUID) return;
    const root = win.document.documentElement;
    const owner = win.crypto.randomUUID();
    const key = prefix + owner;
    const received = new Set();
    let active = true;
    let listener;
    try {
        listener = storage.listenValue(key, (name, _old, value) => {
            if (!active || name !== key || typeof value !== "string") return;
            let data;
            try { data = JSON.parse(value); } catch { return; }
            try {
                const { payload, movie, origin } = data ?? {};
                if (origin !== win.location.origin || !payload?.attemptId || !movie || payload.carNum !== movie.carNum
                    || received.has(payload.attemptId)) return;
                received.add(payload.attemptId);
                if (received.size > 128) received.delete(received.values().next().value);
                accept(payload, movie);
            } finally {
                if (storage.getValue(key) === value) storage.removeValue(key);
            }
        });
    } catch { return; }
    if (listener == null) return;
    root.setAttribute(attribute, owner);
    return () => {
        active = false;
        if (root.getAttribute(attribute) === owner) root.removeAttribute(attribute);
        storage.unlistenValue(listener);
        storage.removeValue(key);
    };
}

/** @param {any} win @param {import("../../services/storage-service.js").StorageService | undefined} storage @param {any} payload @param {any} movie */
export function handoffVerification(win, storage, payload, movie) {
    if (!storage?.setValue || !win?.top || win === win.top || !movie?.carNum) return false;
    try {
        const owner = win.top.document.documentElement.getAttribute(attribute);
        if (!owner || !/^[a-f0-9-]{36}$/i.test(owner)) return false;
        const fields = ["carNum", "movieId", "title", "actress", "names", "publishTime", "source", "detailUrl", "surface", "cover"];
        const record = Object.fromEntries(fields.filter(field => typeof movie[field] === "string").map(field => [field, movie[field]]));
        storage.setValue(prefix + owner, JSON.stringify({ origin: win.top.location.origin, payload, movie: record }));
        return true;
    } catch { return false; }
}
