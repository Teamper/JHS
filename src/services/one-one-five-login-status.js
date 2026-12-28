// @ts-check
import { LifecycleScope } from "../core/lifecycle-scope.js";
import { parseBooleanSetting } from "../core/feature-helpers.js";

// Display hint only. Never use this cache to authorize a request or identify an account.
const key = "jhs_115_login_status_v1";
const labels = { ready: "已登录", signedOut: "未登录", failed: "检测失败", checking: "检测中", idle: "未知" };
/** @typedef {keyof typeof labels} State */
/** @typedef {{state: "ready"|"signedOut"|"failed", at: number}} Hint */

export class One115LoginStatus {
    /** @type {State} */ state = "idle";
    /** @type {Set<(label:string)=>void>} */ listeners = new Set();
    /** @type {((state: Hint["state"])=>void) | undefined} */ record;

    /** @param {(label:string)=>void} listener */
    subscribe(listener) {
        this.listeners.add(listener);
        listener(labels[this.state]);
        return () => this.listeners.delete(listener);
    }

    /** @param {State} state */
    publish(state) {
        this.state = state;
        for (const listener of this.listeners) listener(labels[state]);
    }

    /** @param {Window} win @param {any} settings @param {LifecycleScope} owner
     * @param {(scope: LifecycleScope)=>Promise<{authenticated:boolean}>} check */
    start(win, settings, owner, check) {
        const doc = win.document;
        /** @type {LifecycleScope | null} */ let request = null;
        /** @type {Hint | null} */ let latest = null;
        let timer = 0;
        const enabled = () => {
            const snapshot = settings.snapshot();
            return parseBooleanSetting(snapshot.enable115Offline, false) || parseBooleanSetting(snapshot.enable115Match, false);
        };
        const cancel = () => {
            win.clearTimeout(timer);
            request?.dispose();
            request = null;
        };
        const restore = (returning = false) => {
            try {
                const hint = JSON.parse(win.localStorage.getItem(key) || "null");
                if (["ready", "signedOut", "failed"].includes(hint?.state) && Number.isSafeInteger(hint.at)
                    && hint.at <= Date.now() && (!latest || hint.at > latest.at)) latest = hint;
            } catch { /* Storage can be unavailable in privacy mode. */ }
            if (!latest || returning && latest.state !== "ready" && Date.now() - latest.at > 2000) return false;
            const remaining = latest.at + (latest.state === "failed" ? 60000 : 600000) - Date.now();
            if (remaining <= 0) return false;
            win.clearTimeout(timer);
            this.publish(latest.state);
            if (!doc.hidden) timer = win.setTimeout(refresh, remaining);
            return true;
        };
        /** @param {Hint["state"]} state */
        const record = (state) => {
            if (owner.disposed || !enabled()) return;
            cancel();
            latest = { state, at: Date.now() };
            try { win.localStorage.setItem(key, JSON.stringify(latest)); } catch { /* Keep the page-local hint. */ }
            restore();
        };
        this.record = record;
        const refresh = (returning = false) => {
            if (owner.disposed) return;
            if (!enabled()) { cancel(); this.publish("idle"); return; }
            if (doc.hidden) { cancel(); return; }
            if (request || restore(returning)) return;
            const scope = request = new LifecycleScope("115-login-probe");
            const run = async () => {
                if (scope.disposed) return;
                if (doc.hidden) { cancel(); return; }
                if (restore(returning)) { cancel(); return; }
                this.publish("checking");
                const result = await check(scope);
                if (!scope.disposed) record(result.authenticated ? "ready" : "signedOut");
            };
            const locks = win.navigator.locks;
            void (locks ? locks.request(key, { signal: scope.signal }, run) : run()).catch(error => {
                if (!scope.disposed) record(error?.code === "AUTH_REQUIRED" ? "signedOut" : "failed");
            });
        };
        owner.listen(doc, "visibilitychange", () => refresh(true));
        owner.listen(win, "focus", () => refresh(true));
        owner.listen(win, "storage", event => {
            if (/** @type {StorageEvent} */ (event).key === key && enabled() && restore()) {
                request?.dispose();
                request = null;
            }
        });
        owner.listen(settings, "settings.changed", event => {
            const names = /** @type {CustomEvent} */ (event).detail?.names;
            if (!names || names.includes("enable115Offline") || names.includes("enable115Match")) refresh();
        });
        owner.addCleanup(() => { cancel(); this.record = undefined; this.publish("idle"); });
        timer = win.setTimeout(refresh, 0);
    }
}
