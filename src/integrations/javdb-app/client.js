// @ts-check
import { JhsError } from "../../core/jhs-error.js";
import { createDeviceManager } from "./device-manager.js";
import { JAVDB_APP_PROFILE } from "./protocol/profile.js";
import { buildAppRequest, hex, validCredentialValue as valid } from "./protocol/request.js";
import { classifyAppResponse, sanitizeTransportError, toAppError } from "./protocol/response.js";

/** @typedef {import("../../core/lifecycle-scope.js").LifecycleScope} Scope */
/** @typedef {{scope?: Scope, auth?: boolean, allowAuthFallback?: boolean, revision?: string|null, method?: "GET"|"POST"|"DELETE"}} Options */
/** @typedef {{id:string, secret:string}} Device */
/** @typedef {Record<string,string|number|boolean>} Params */

/** @param {{onHealth?:(health:Record<string,string>)=>void, http: Pick<import("../../services/http-service.js").HttpService,"request">, credential: ReturnType<typeof import("../../services/javdb-app-credential-service.js").createJavDbAppCredentialService>}} dependencies */
export function createJavDbAppClient({ http, credential, onHealth }) {
    const devices = createDeviceManager(credential, register);
    const deviceUuid = globalThis.crypto?.randomUUID?.() ?? hex(crypto.getRandomValues(new Uint8Array(16)).buffer);
    let generation = 0;
    let expired = false;

    /** @param {string} path @param {Params} params @param {Options} options @param {Device} device @param {string} token */
    async function send(path, params, { scope, method = "GET" }, device, token) {
        const registration = path === "/v2/devices";
        const config = await buildAppRequest(path, params, { method, device, deviceUuid, token });
        scope?.assertActive();
        let response;
        try {
            response = await http.request(config, scope);
        } catch (error) {
            scope?.assertActive();
            throw sanitizeTransportError(error);
        }
        scope?.assertActive();
        const classified = classifyAppResponse(response, { method, registration });
        const { kind } = classified;
        onHealth?.({ protocolState: kind, deviceState: kind === "device-expired" ? "expired" : registration && kind !== "ok" ? "failed" : "ready" });
        if (kind === "ok") return classified.data;
        if (kind === "device-expired") devices.invalidate(device);
        if (kind === "auth-required" && classified.action && token && token === await credential.read()) expired = true;
        throw toAppError(classified, { token });
    }

    /** @param {Scope} scope */
    async function register(scope) {
        scope.assertActive();
        const data = await send("/v2/devices", {}, { method: "POST", scope }, JAVDB_APP_PROFILE.application, "");
        scope.assertActive();
        if (!valid(data?.device_id) || !valid(data?.device_secret)) throw new Error("设备注册失败");
        return { id: data.device_id, secret: data.device_secret };
    }

    /** @param {string} path @param {Params} params @param {Options} options @param {string} token */
    async function executeWithDeviceRecovery(path, params, { scope, auth, method = "GET" }, token) {
        const current = generation;
        const device = await devices.acquire(scope);
        scope?.assertActive();
        if (auth && generation !== current) throw new Error("登录状态已变化");
        try {
            return await send(path, params, { scope, method }, device, token);
        } catch (error) {
            if (!(error instanceof JhsError) || error.details?.reason !== "device-expired") throw error;
            scope?.assertActive();
            const next = await devices.acquire(scope);
            scope?.assertActive();
            if (method !== "GET" && path !== "/v1/auth/captcha") throw new Error("设备已更新，请确认后重新提交");
            if (auth && generation !== current) throw new Error("登录状态已变化");
            return await send(path, params, { scope, method }, next, token);
        }
    }

    /** @param {string} path @param {Params} [params] @param {Options} [options] */
    async function request(path, params = {}, options = {}) {
        const { scope, auth, allowAuthFallback = false, method = "GET" } = options;
        scope?.assertActive();
        if (typeof path !== "string" || !/^\/v[1-9]\d*(?:\/[a-zA-Z0-9_-]+)+$/.test(path) || path === "/v2/devices"
            || !["GET", "POST", "DELETE"].includes(method)) throw new Error("无效的 JavDB App 请求");
        const current = generation;
        const entry = auth === true ? await credential.session() : null;
        if (options.revision !== undefined && (!options.revision || entry?.revision !== options.revision)) {
            throw new JhsError("AUTH_REQUIRED", "App 账号已变化，请重新打开影片管理");
        }
        const token = entry?.token || "";
        if (auth === true && !valid(token)) throw new JhsError("AUTH_REQUIRED", "请先登录 JavDB App");
        scope?.assertActive();
        let result;
        try {
            result = await executeWithDeviceRecovery(path, params, { scope, auth, method }, token);
        } catch (error) {
            if (method === "GET" && auth !== true && allowAuthFallback && error instanceof JhsError && error.code === "AUTH_REQUIRED") {
                const fallback = await credential.session();
                scope?.assertActive();
                if (valid(fallback?.token) && !expired) {
                    if (generation !== current) throw new Error("登录状态已变化");
                    result = await executeWithDeviceRecovery(path, params, { scope, auth: true, method }, fallback.token);
                    if (generation !== current) throw new Error("登录状态已变化");
                    return result;
                }
            }
            throw error;
        }
        if (auth && generation !== current) throw new Error("登录状态已变化");
        return result;
    }

    async function status() {
        const { token, revision } = await credential.session();
        const loggedIn = valid(token);
        return { revision, loggedIn: loggedIn && !expired, label: loggedIn ? (expired ? "登录已失效" : "已登录") : "未登录" };
    }

    return {
        request, status, profileId: JAVDB_APP_PROFILE.id,
        /** @param {Options} [options] */
        async checkDevice({ scope } = {}) {
            await request("/v1/startup", {}, { scope });
        },
        /** @param {Options} [options] */
        async captcha({ scope } = {}) {
            const data = await request("/v1/auth/captcha", {}, { method: "POST", scope });
            const image = data?.image;
            const mime = typeof image === "string" && (image.startsWith("iVBORw0KGgo") ? "png" : image.startsWith("/9j/") ? "jpeg" : image.startsWith("R0lGOD") ? "gif" : "");
            if (!mime || !valid(data.captcha_key) || data.captcha_type !== "image" || image.length > 2000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image)
                || image.length % 4) throw new Error("验证码图片无效");
            return { key: data.captcha_key, image: "data:image/" + mime + ";base64," + image, expiresIn: Number(data.expires_in) || 0 };
        },
        /** @param {{username:string,password:string,captchaKey:string,captcha:string}} input @param {Options} [options] */
        async login({ username, password, captchaKey, captcha }, { scope } = {}) {
            const current = ++generation;
            const data = await request("/v1/sessions", { username, password, captcha_key: captchaKey, captcha }, { method: "POST", scope });
            const token = data?.token || data?.access_token;
            if (!valid(token)) throw new Error("登录失败");
            const assertActive = () => {
                scope?.assertActive();
                if (current !== generation) throw new Error("登录已取消");
            };
            assertActive();
            await credential.save(token, assertActive);
            expired = false;
            return status();
        },
        async logout() {
            generation++;
            await credential.clear();
            expired = false;
            return status();
        },
        /** @param {Options} [options] */
        async check({ scope } = {}) {
            const before = await status();
            const profile = await request("/v1/users", {}, { scope, auth: true, revision: before.revision ?? undefined });
            expired = false;
            const session = await status();
            if (session.revision !== before.revision) throw new JhsError("AUTH_REQUIRED", "App 账号已变化，请重试");
            const user = profile?.user ?? profile;
            return { ...session, label: String(user?.username || user?.name || (user?.id ? "用户 " + user.id : session.label)) };
        },
    };
}
