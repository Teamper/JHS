// @ts-check
import { JhsError } from "../core/jhs-error.js";

/** @param {unknown} appError @param {unknown} webError @param {any[]} attempts */
function combine(appError, webError, attempts) {
    if (webError instanceof JhsError && ["AUTH_REQUIRED", "VIP_REQUIRED"].includes(webError.code)) {
        const appReason = appError instanceof Error && appError.message ? appError.message : "JavDB App 请求失败";
        return new JhsError(webError.code, `${appReason}；回退网页失败：${webError.message}`, {
            source: "javdb-app",
            cause: appError,
            details: {
                ...(webError.details || {}),
                appCode: appError instanceof JhsError ? appError.code : "ERROR",
                appReason, attempts,
                reason: appError instanceof JhsError ? appError.details?.reason : undefined,
            },
        });
    }
    return webError;
}

/** @param {import("./javdb-app-service.js").JavDbAppService} app @param {any} web */
export function createJavDbReadRouter(app, web) {
    /** @param {string} method @param {string} capability @param {number} limit */
    const tab = (method, capability, limit) => async (/** @type {any} */ ref, /** @type {any} */ options = {}) => {
        const useApp = app.enabled && ref.movieId && options.source !== "web";
        const providers = [];
        if (useApp || options.source === "app") providers.push({
            source: "app", profile: app.enabled ? app.adapter.session.profileId : "",
            run: async () => Object.assign(await app.request(options.scope, scope =>
                app.adapter[method](ref.movieId, { ...options, scope, limit })), { source: "app" }),
            stop: () => !app.enabled,
        });
        if (options.source !== "app") providers.push({
            source: "web", run: async () => Object.assign(await web[method](ref, options), { source: "web" }),
        });
        /** @type {any} */
        let primary;
        const result = await app.fallback.execute(capability, providers, {
            signal: options.scope?.signal, combine,
            onResult(source, health) {
                if (source === "app") primary = health;
                app.diagnostics?.updateProvider(capability, {
                    preferredSource: useApp ? "app" : "web", activeSource: source,
                    lastFallback: useApp && source === "web" ? "web" : "none",
                    ...(primary ?? health), updatedAt: Date.now(),
                });
            },
        });
        result.fallbackUsed = Boolean(useApp && result.source === "web");
        return result;
    };
    /** @param {string} method */
    const movie = method => async (/** @type {any} */ ref, /** @type {any} */ options = {}) =>
        app.fallback.execute("javdb.movie." + method, [
            { source: "web", run: () => web[method](ref, options), accept: result => result != null || !app.enabled,
                stop: error => !app.enabled || (error instanceof JhsError && error.code === "INVALID_URL") },
            { source: "app", get profile() { return app.enabled ? app.adapter.session.profileId : ""; },
                eligible: async () => app.enabled && (await app.status()).loggedIn,
                run: () => app.request(options.scope, scope => app.adapter.movies[method](ref, { ...options, scope })) },
        ], { signal: options.scope?.signal });
    return Object.freeze({ ...web, listReviews: tab("listReviews", "javdb.movie.reviews", 10),
        resetAppCooldown: app.fallback.reset,
        listRelated: tab("listRelated", "javdb.movie.related", 20),
        resolveMovie: movie("resolveMovie"), getDetail: movie("getDetail"), listMagnets: movie("listMagnets") });
}
