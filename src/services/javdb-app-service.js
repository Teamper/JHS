// @ts-check
import { JhsError, isAbortError, throwIfAborted } from "../core/jhs-error.js";
import { LifecycleScope } from "../core/lifecycle-scope.js";

/** Keep one provider per page sequence. Account mutations never use the web fallback. */
export class JavDbAppService {
    /** @param {{integrations:any,settings:any,scope:LifecycleScope}} deps */
    constructor({ integrations, settings, scope }) {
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
            return result;
        } finally {
            this.requests.delete(scope);
            release?.();
            scope.dispose();
        }
    }

    status() { return this.adapter.session.status(); }
    logout() { return this.adapter.session.logout(); }
    /** @param {any} parent */
    checkDevice(parent) { return this.request(parent, scope => this.adapter.session.checkDevice({ scope }), true); }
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
    withWeb(web) {
        /** @param {string} method */
        const tab = method => async (/** @type {any} */ ref, /** @type {any} */ options = {}) => {
            /** @type {unknown} */
            let appError = null;
            if (this.enabled && ref.movieId && options.source !== "web") {
                try {
                    const rows = await this.request(options.scope, scope => this.adapter[method](ref.movieId, {
                        ...options, scope, limit: method === "listReviews" ? 10 : 20,
                    }));
                    return Object.assign(rows, { source: "app" });
                } catch (error) {
                    throwIfAborted(options.scope?.signal);
                    if (options.source === "app" || !this.enabled || isAbortError(error)) throw error;
                    appError = error;
                }
            }
            try {
                return Object.assign(await web[method](ref, options), { source: "web" });
            } catch (webError) {
                throwIfAborted(options.scope?.signal);
                if (!appError || isAbortError(webError)) throw webError;
                if (webError instanceof JhsError && ["AUTH_REQUIRED", "VIP_REQUIRED"].includes(webError.code)) {
                    const appReason = appError instanceof Error && appError.message ? appError.message : "JavDB App 请求失败";
                    throw new JhsError(webError.code, `${appReason}；回退网页失败：${webError.message}`, {
                        source: "javdb-app",
                        cause: appError,
                        details: {
                            ...(webError.details || {}),
                            appCode: appError instanceof JhsError ? appError.code : "ERROR",
                            appReason,
                        },
                    });
                }
                throw webError;
            }
        };
        /** @param {string} method */
        const movie = method => async (/** @type {any} */ ref, /** @type {any} */ options = {}) => {
            try {
                const result = await web[method](ref, options);
                if (result != null || !this.enabled || !(await this.status()).loggedIn) return result;
            } catch (error) {
                throwIfAborted(options.scope?.signal);
                if (!this.enabled || isAbortError(error) || (error instanceof JhsError && ["INVALID_URL", "VIP_REQUIRED"].includes(error.code))
                    || !(await this.status()).loggedIn) throw error;
            }
            return this.request(options.scope, scope => this.adapter.movies[method](ref, { ...options, scope }));
        };
        return Object.freeze({ ...web, listReviews: tab("listReviews"), listRelated: tab("listRelated"),
            resolveMovie: movie("resolveMovie"), getDetail: movie("getDetail"), listMagnets: movie("listMagnets") });
    }
}
