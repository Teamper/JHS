// @ts-check
import { JhsError, isAbortError, throwIfAborted } from "../core/jhs-error.js";
import { createCapabilityFallback } from "./capability-fallback.js";
import { createJavDbReadRouter } from "./javdb-read-router.js";
import { LifecycleScope } from "../core/lifecycle-scope.js";

/** Keep one provider per page sequence. Account mutations never use the web fallback. */
export class JavDbAppService {
    /** @param {{integrations:any,settings:any,scope:LifecycleScope,diagnostics?:import("./diagnostics-service.js").DiagnosticsService}} deps */
    constructor({ integrations, settings, scope, diagnostics }) {
        this.diagnostics = diagnostics;
        this.fallback = createCapabilityFallback();
        this.integrations = integrations;
        this.settings = settings;
        /** @type {Set<LifecycleScope>} */
        this.requests = new Set();
        const cancel = () => { for (const request of this.requests) request.dispose(); };
        scope.listen(settings, "settings.changed", event => {
            if (!this.enabled && /** @type {CustomEvent} */ (event).detail?.names?.includes("enableJavDbApp")) cancel();
        });
        scope.addCleanup(cancel);
    }

    get enabled() { return this.settings.snapshot().enableJavDbApp === "yes"; }
    get adapter() { return this.integrations.getAdapter("javdb-app"); }

    /** @param {any} parent @param {(scope:LifecycleScope)=>Promise<any>} run @param {boolean} [accountAction] */
    async request(parent, run, accountAction = false) {
        if (!accountAction && !this.enabled) throw new JhsError("UNSUPPORTED", "请在浏览设置中启用 JavDB App 并保存");
        throwIfAborted(parent?.signal);
        const scope = new LifecycleScope("javdb-app");
        this.requests.add(scope);
        const release = parent?.addCleanup?.(() => scope.dispose());
        try {
            const result = await run(scope);
            throwIfAborted(scope.signal);
            this.reportHealth("ok");
            return result;
        } catch (error) {
            throwIfAborted(scope.signal);
            if (!isAbortError(error)) this.reportHealth(error instanceof JhsError ? String(error.details?.reason ?? error.code) : "error");
            throw error;
        } finally {
            this.requests.delete(scope);
            release?.();
            scope.dispose();
        }
    }

    /** @param {string} protocolState */
    reportHealth(protocolState) {
        this.diagnostics?.updateProvider("javdb-app", {
            profile: this.adapter.session.profileId, protocolState, updatedAt: Date.now(),
            deviceState: protocolState === "ok" ? "ready" : protocolState === "device-expired" ? "expired" : "unknown",
        });
    }

    status() { return this.adapter.session.status(); }
    logout() { return this.adapter.session.logout(); }
    /** @param {any} parent */
    async checkDevice(parent) {
        await this.request(parent, scope => this.adapter.session.checkDevice({ scope }), true);
        this.fallback.resetCooldown();
    }
    /** @param {any} parent */
    check(parent) { return this.request(parent, scope => this.adapter.session.check({ scope }), true); }
    /** @param {any} parent */
    captcha(parent) { return this.request(parent, scope => this.adapter.session.captcha({ scope }), true); }
    /** @param {any} form @param {any} parent */
    async login(form, parent) {
        const state = await this.request(parent, scope => this.adapter.session.login(form, { scope }), true);
        if (state.loggedIn && !this.enabled) {
            try { await this.settings.set("enableJavDbApp", "yes"); }
            catch { throw new Error("已登录，但自动开启失败，请在浏览设置中启用 JavDB App"); }
        }
        return state;
    }
    /** @param {any} query @param {any} parent */
    browse(query, parent) { return this.request(parent, scope => this.adapter.browse(query, { scope })); }
    /** @param {string} id @param {any} parent */
    movieState(id, parent) { return this.request(parent, scope => this.adapter.library.movieState(id, { scope })); }
    /** @param {string} id @param {any} parent */
    memberships(id, parent) { return this.request(parent, scope => this.adapter.library.memberships(id, { scope })); }
    /** @param {any} input @param {any} parent */
    setMembership(input, parent) { return this.request(parent, scope => this.adapter.library.setMembership({ ...input, revision: input.revision ?? null }, { scope })); }
    /** @param {any} input @param {any} parent */
    setState(input, parent) { return this.request(parent, scope => this.adapter.library.setState({ ...input, revision: input.revision ?? null }, { scope })); }

    /** @param {any} web */
    withWeb(web) { return createJavDbReadRouter(this, web); }
}
