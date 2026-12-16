// @ts-check
import { JAVDB_APP_PROFILE as profile } from "./profile.js";
/** @typedef {{id:string, secret:string}} Device */
/** @typedef {Record<string,string|number|boolean>} Params */
const encoder = new TextEncoder();
/** @param {ArrayBuffer} bytes */
export function hex(bytes) {
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** @param {unknown} value */
export function validCredentialValue(value) {
    return typeof value === "string" && /^[!-~]+$/.test(value);
}

/** @param {Device} device @param {string} method @param {URL} url @param {string} body */
export async function signAppRequest({ id, secret }, method, url, body) {
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = hex(crypto.getRandomValues(new Uint8Array(16)).buffer);
    const digest = hex(await crypto.subtle.digest("SHA-256", encoder.encode(body)));
    const canonical = [profile.signatureVersion, method, url.pathname, url.search.slice(1), digest, ts, nonce, id].join("\n");
    const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return { "X-JD-Ts": ts, "X-JD-Nonce": nonce, "X-JD-Sign": hex(await crypto.subtle.sign("HMAC", key, encoder.encode(canonical))) };
}

/** @param {string} path @param {Params} params @param {{method:"GET"|"POST"|"DELETE",device:Device,deviceUuid:string,token?:string}} options */
export async function buildAppRequest(path, params, { method, device, deviceUuid, token = "" }) {
    const { origin, appChannel, appVersion, appVersionNumber, platform, systemVersion, deviceModel, deviceName } = profile;
    const publicParams = {
        app_channel: appChannel, app_version: appVersion, app_version_number: appVersionNumber,
        platform, system_version: systemVersion, device_model: deviceModel, device_name: deviceName, device_uuid: deviceUuid,
    };
    const registration = path === "/v2/devices";
    const url = new URL("/api" + path, origin);
    const merged = registration ? {} : { ...publicParams, ...params };
    const form = new URLSearchParams(Object.entries(merged).map(([key, value]) => [key, String(value)]));
    form.sort();
    const body = method === "POST" ? form.toString() : "";
    if (method !== "POST") url.search = form.toString();
    const headers = {
        Accept: "application/json", "Accept-Language": "zh-CN",
        [registration ? "X-JD-Key" : "X-JD-Device"]: device.id,
        ...await signAppRequest(device, method, url, body),
        ...(method === "POST" && { "Content-Type": "application/x-www-form-urlencoded" }),
        ...(token && { Authorization: "Bearer " + token }),
    };
    return {
        providerId: "javdb-app", method, url: url.href, headers, body: method === "POST" ? body : undefined,
        retryCount: 0, cacheScope: /** @type {const} */ ("none"), acceptableStatuses: [400, 401, 403, 404, 422, 426],
        requestOptions: { anonymous: true, fetch: true, redirect: "error" },
        urlPolicy: { trustClass: /** @type {const} */ ("builtin-public"), hosts: [url.hostname], expectedOrigin: origin, expectedUrl: url.href },
    };
}
