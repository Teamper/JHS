// @ts-check
import { JhsError } from "../../core/jhs-error.js";
import { createDeviceManager } from "./device-manager.js";
/** @typedef {import("../../core/lifecycle-scope.js").LifecycleScope} Scope */
/** @typedef {{scope?: Scope, auth?: boolean, revision?: string|null, method?: "GET"|"POST"|"DELETE"}} Options */
/** @typedef {{id:string, secret:string}} Device */
/** @typedef {Record<string,string|number|boolean>} Params */
class DeviceExpired extends Error {}
const origin = "https://jdforrepam.com";
// Application registration credentials from FlanChanXwO/javdb-cli (64886ce),
// internal/javdb/protocol/signature/sign.go. MIT License; see device-manager.js.
const application = Object.freeze({
    id: "zgderkluz0",
    secret: "e1184d85e8e82e466ecc6d6932462eeae0ef6856f15288222234d107b1f812b6",
});
const encoder = new TextEncoder();
/** @param {ArrayBuffer} bytes */
function hex(bytes) {
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** @param {Device} device @param {string} method @param {URL} url @param {string} body */
async function sign({ id, secret }, method, url, body) {
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = hex(crypto.getRandomValues(new Uint8Array(16)).buffer);
    const digest = hex(await crypto.subtle.digest("SHA-256", encoder.encode(body)));
    const canonical = ["JD2", method, url.pathname, url.search.slice(1), digest, ts, nonce, id].join("\n");
    const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return { "X-JD-Ts": ts, "X-JD-Nonce": nonce, "X-JD-Sign": hex(await crypto.subtle.sign("HMAC", key, encoder.encode(canonical))) };
}

/** @param {{http: Pick<import("../../services/http-service.js").HttpService,"request">, credential: ReturnType<typeof import("../../services/javdb-app-credential-service.js").createJavDbAppCredentialService>}} dependencies */
export function createJavDbAppClient({ http, credential }) {
    const devices = createDeviceManager(credential, register);
    let generation = 0;
    let expired = false;

    /** @param {string} path @param {Params} params @param {Options} options @param {Device} device @param {string} token */
    async function send(path, params, { scope, method = "GET" }, device, token) {
        const url = new URL("/api" + path, origin);
        const form = new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));
        form.sort();
        const body = path === "/v2/devices" ? JSON.stringify(params) : method === "POST" ? form.toString() : "";
        if (method !== "POST") url.search = form.toString();
        const registration = path === "/v2/devices";
        const headers = {
            Accept: "application/json", "Accept-Language": "zh-CN",
            [registration ? "X-JD-Key" : "X-JD-Device"]: device.id,
            ...await sign(device, method, url, body),
            ...(method === "POST" && { "Content-Type": registration ? "application/json" : "application/x-www-form-urlencoded" }),
            ...(token && { Authorization: "Bearer " + token }),
        };
        scope?.assertActive();
        let payload;
        try {
            const response = await http.request({
                providerId: "javdb-app", method, url: url.href, headers, body: method === "POST" ? body : undefined,
                retryCount: 0, cacheScope: "none", requestOptions: { anonymous: true, fetch: true, redirect: "error" },
                urlPolicy: { trustClass: "builtin-public", hosts: [url.hostname], expectedOrigin: origin, expectedUrl: url.href },
            }, scope);
            scope?.assertActive();
            if (response.status === 204 && method === "DELETE") return null;
            if (response.status >= 300) throw new Error();
            const raw = response.data ?? response.responseText;
            payload = typeof raw === "string" ? JSON.parse(raw) : raw;
        } catch {
            scope?.assertActive();
            throw new Error("JavDB App 请求失败");
        }
        if (![true, 1].includes(payload?.success)) {
            if (!registration && payload?.action === "DeviceExpired") {
                devices.invalidate(device);
                throw new DeviceExpired("设备已失效，请重试");
            }
            if (["JWTVerificationError", "Unauthorized"].includes(payload?.action)) {
                if (token && token === await credential.read()) expired = true;
                throw new JhsError("AUTH_REQUIRED", token ? "JavDB App 登录已失效，请重新登录" : "请先登录 JavDB App");
            }
            throw new Error("JavDB App 未接受请求");
        }
        return payload.data;
    }

    /** @param {Scope} scope */
    async function register(scope) {
        scope.assertActive();
        const data = await send("/v2/devices", { platform: "android", app_version: "official", app_version_number: "1.9.44" },
            { method: "POST", scope }, application, "");
        scope.assertActive();
        if (!valid(data?.device_id) || !valid(data?.device_secret)) throw new Error("设备注册失败");
        return { id: data.device_id, secret: data.device_secret };
    }

    /** @param {string} path @param {Params} [params] @param {Options} [options] */
    async function request(path, params = {}, options = {}) {
        const { scope, auth, method = "GET" } = options;
        scope?.assertActive();
        if (typeof path !== "string" || !/^\/v[1-9]\d*(?:\/[a-zA-Z0-9_-]+)+$/.test(path) || path === "/v2/devices"
            || !["GET", "POST", "DELETE"].includes(method)) throw new Error("无效的 JavDB App 请求");
        const current = generation;
        const entry = auth === true ? await credential.session() : null;
        if (options.revision !== undefined && (!options.revision || entry?.revision !== options.revision)) {
            throw new JhsError("AUTH_REQUIRED", "App 账号已变化，请重新打开影片管理");
        }
        const token = entry?.token || "";
        if (auth === true && !valid(token)) throw new Error("请先登录 JavDB App");
        scope?.assertActive();
        const device = await devices.acquire(scope);
        scope?.assertActive();
        if (auth && generation !== current) throw new Error("登录状态已变化");
        let result;
        try { result = await send(path, params, { scope, method }, device, token); }
        catch (error) {
            if (!(error instanceof DeviceExpired)) throw error;
            scope?.assertActive();
            const next = await devices.acquire(scope);
            scope?.assertActive();
            if (method !== "GET" && path !== "/v1/auth/captcha") throw new Error("设备已更新，请确认后重新提交");
            if (auth && generation !== current) throw new Error("登录状态已变化");
            result = await send(path, params, { scope, method }, next, token);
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
        request, status,
        /** @param {Options} [options] */
        async checkDevice({ scope } = {}) {
            await request("/v1/startup", { platform: "android", app_channel: "official",
                app_version: "1.9.44", app_version_number: "10944" }, { scope });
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

/** @param {unknown} value */
function valid(value) {
    return typeof value === "string" && /^[!-~]+$/.test(value);
}

