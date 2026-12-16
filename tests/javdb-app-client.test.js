import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { JhsError } from "../src/core/jhs-error.js";
import { createHash, createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createJavDbAppClient } from "../src/integrations/javdb-app/client.js";
import { createJavDbAppCredentialService } from "../src/services/javdb-app-credential-service.js";
import { CredentialService, CREDENTIAL_KEYS } from "../src/services/credential-service.js";
import { readPortableData } from "../src/core/migration.js";
import { CURRENT_DATA_VERSION } from "../src/core/constants.js";

const login = { username: "test", password: "fixture+password", captchaKey: "key", captcha: "123" };
const ok = data => ({ status: 200, data: { success: 1, data } });
async function setup() {
    const values = new Map();
    const storage = {
        getValue: (key, fallback) => values.get(key) ?? fallback,
        setValue: (key, value) => values.set(key, value),
        removeValue: key => values.delete(key),
    };
    const credential = new CredentialService(storage, {});
    const service = createJavDbAppCredentialService({ storage, credential });
    let deviceNumber = 0;
    const request = vi.fn(async ({ url }) => {
        if (url.endsWith("/devices")) return ok({ device_id: "device-" + ++deviceNumber, device_secret: "device-secret" });
        if (url.endsWith("/sessions")) return ok({ access_token: "fixture-token" });
        if (url.endsWith("/captcha")) return ok({ captcha_type: "image", image: "iVBORw0KGgo=", captcha_key: "key", expires_in: 60 });
        return ok({ id: 42 });
    });
    const client = createJavDbAppClient({ http: { request }, credential: service });
    return { client, request, values, service };
}

describe("JavDB App offline client", () => {
    it("signs exact wire bytes, shares registration and isolates account headers", async () => {
        const { client, request } = await setup();
        await expect(client.check()).rejects.toThrow("请先登录");
        expect(request).not.toHaveBeenCalled();
        const [captcha, result] = await Promise.all([client.captcha(), client.request("/v1/items", { q: "中 +", a: 2 })]);
        expect(result).toEqual({ id: 42 });
        expect(captcha).toEqual({ key: "key", image: "data:image/png;base64,iVBORw0KGgo=", expiresIn: 60 });
        await client.login(login);
        await client.request("/v1/items");
        await client.check();
        expect(request).toHaveBeenCalledTimes(6);
        for (const [{ url, method, headers, body, requestOptions, retryCount }] of request.mock.calls) {
            const target = new URL(url);
            expect(target.origin).toBe("https://jdforrepam.com");
            expect(headers.Authorization).toBe(target.pathname.endsWith("/users") ? "Bearer fixture-token" : undefined);
            expect(requestOptions).toMatchObject({ redirect: "error", anonymous: true });
            expect(retryCount).toBe(0);
            const message = ["JD2", method, target.pathname, target.search.slice(1), createHash("sha256").update(body ?? "").digest("hex"),
                headers["X-JD-Ts"], headers["X-JD-Nonce"], headers["X-JD-Key"] || headers["X-JD-Device"]].join("\n");
            expect(headers["X-JD-Key"] || headers["X-JD-Device"]).toMatch(/^(zgderkluz0|device-\d+)$/);
            const signingKey = headers["X-JD-Key"]
                ? "e1184d85e8e82e466ecc6d6932462eeae0ef6856f15288222234d107b1f812b6"
                : "device-secret";
            expect(headers["X-JD-Sign"]).toBe(createHmac("sha256", signingKey).update(message).digest("hex"));
        }
        expect(request.mock.calls[3][0].body).toContain("password=fixture%2Bpassword");
    });

    it("keeps credentials outside portable backups and clears encrypted account records", async () => {
        const { client, values, service } = await setup();
        await client.login(login);
        expect(await service.read()).toBe("fixture-token");
        expect(values.get(CREDENTIAL_KEYS.javdbToken)).toMatchObject({ schema: 2, ciphertext: expect.any(String) });
        expect(JSON.stringify([...values])).not.toMatch(/fixture-token|fixture\+password|device-secret/);
        const backup = await readPortableData({ get: key => values.get(key) }, CURRENT_DATA_VERSION);
        expect(backup).toEqual({ data_version: CURRENT_DATA_VERSION });
        await client.logout();
        expect(await service.read()).toBe("");
        expect(values.get(CREDENTIAL_KEYS.javdbToken)).toMatchObject({ deleted: true });
    });

    it("rejects unsafe paths, non-raster challenges and raw transport errors", async () => {
        const { client, request } = await setup();
        for (const path of ["//evil.test", "/v1/../users", "/v1/%2e", "/v1/a?x", "/v2/devices"]) {
            await expect(client.request(path)).rejects.toThrow();
        }
        expect(request).not.toHaveBeenCalled();
        await client.captcha();
        request.mockResolvedValueOnce(ok({ captcha_key: "key", captcha_type: "image", image: "data:image/svg+xml;base64,abcd" }));
        await expect(client.captcha()).rejects.toThrow("验证码图片无效");
        request.mockRejectedValueOnce(new Error(login.password));
        await expect(client.login(login)).rejects.toThrow(/^JavDB App 请求失败$/);
    });

    it("refuses writes after another tab has changed the account", async () => {
        const { client, request, service } = await setup();
        await client.login(login);
        const { revision } = await client.check();
        await service.save("another-token", () => {});
        request.mockClear();
        await expect(client.request("/v1/lists/L1/movie_actions", {}, { method: "POST", auth: true, revision }))
            .rejects.toMatchObject({ code: "AUTH_REQUIRED" });
        expect(request).not.toHaveBeenCalled();
    });

    it("reuses the encrypted device in a new client and renews it once after expiry", async () => {
        const { client, request, service } = await setup();
        await client.checkDevice();
        const next = createJavDbAppClient({ http: { request }, credential: service });
        await next.checkDevice();
        expect(request.mock.calls.filter(([o]) => o.url.endsWith("/devices"))).toHaveLength(1);
        request.mockResolvedValueOnce({ status: 200, data: { success: 0, action: "DeviceExpired" } });
        await next.checkDevice();
        expect(request.mock.calls.filter(([o]) => o.url.endsWith("/devices"))).toHaveLength(2);
    });

    it("does not replay account changes after device expiry", async () => {
        const { client, request } = await setup();
        await client.login(login);
        request.mockResolvedValueOnce({ status: 200, data: { success: 0, action: "DeviceExpired" } });
        await expect(client.request("/v1/lists/L/movie_actions", {}, { method: "POST", auth: true })).rejects.toThrow("重新提交");
        expect(request.mock.calls.filter(([o]) => o.url.endsWith("/movie_actions"))).toHaveLength(1);
    });

    it("ignores login responses arriving after logout", async () => {
        const { client, request } = await setup();
        await client.captcha();
        request.mockImplementationOnce(async () => {
            await client.logout();
            return ok({ token: "late" });
        });
        await expect(client.login(login)).rejects.toThrow("登录已取消");
        expect((await client.status()).loggedIn).toBe(false);
    });
    it("detaches one consumer without cancelling the shared device registration", async () => {
        const { client, request } = await setup();
        const scope = new LifecycleScope("first");
        const first = client.captcha({ scope });
        const second = client.captcha();
        scope.dispose();
        await expect(first).rejects.toMatchObject({ name: "AbortError" });
        expect((await second).key).toBe("key");
        expect(request).toHaveBeenCalledTimes(2);
    });

    it("registers with empty form body, includes public params and recovers from HTTP 401 DeviceExpired", async () => {
        const { client, request } = await setup();
        await client.checkDevice();
        const [regCall, startupCall] = request.mock.calls.map(([call]) => call);
        expect(regCall.body).toBe("");
        expect(regCall.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
        expect(regCall.acceptableStatuses).toEqual([400, 401, 403, 404, 422, 426]);
        const startupParams = new URL(startupCall.url).searchParams;
        expect(startupParams.get("app_version")).toBe("1.9.44");
        expect(startupParams.get("app_version_number")).toBe("10944");
        expect(startupParams.get("platform")).toBe("android");
        expect(startupParams.get("device_uuid")).toBeTruthy();

        request.mockResolvedValueOnce({ status: 401, data: { success: 0, action: "DeviceExpired" } });
        await client.checkDevice();
        expect(request.mock.calls.filter(([o]) => o.url.endsWith("/devices"))).toHaveLength(2);
    });

    it("retries public reads with saved App token when anonymous access returns AUTH_REQUIRED", async () => {
        const { client, request } = await setup();
        await client.login(login);
        request.mockResolvedValueOnce({ status: 401, data: { success: 0, action: "Unauthorized" } });
        const result = await client.request("/v1/lists/related", { movie_id: "M1" }, { allowAuthFallback: true });
        expect(result).toEqual({ id: 42 });
        const lastTwo = request.mock.calls.slice(-2).map(([call]) => call);
        expect(lastTwo[0].headers.Authorization).toBeUndefined();
        expect(lastTwo[1].headers.Authorization).toBe("Bearer fixture-token");
        expect((await client.status()).loggedIn).toBe(true);
    });

    it("maps HTTP 404 ResourceNotFound and preserves JhsError transport codes safely", async () => {
        const { client, request } = await setup();
        await client.checkDevice();
        request.mockResolvedValueOnce({ status: 404, data: { success: 0, action: "ResourceNotFound" } });
        await expect(client.request("/v1/movies/M1/reviews")).rejects.toMatchObject({ code: "NOT_FOUND" });
        request.mockRejectedValueOnce(new JhsError("TIMEOUT", "secret-detail"));
        await expect(client.request("/v1/lists/related")).rejects.toMatchObject({ code: "TIMEOUT", message: "JavDB App 请求超时" });
    });
});

it("reports only protocol and device states on actual requests", async () => {
    const { request, service } = await setup();
    const onHealth = vi.fn();
    const client = createJavDbAppClient({ http: { request }, credential: service, onHealth });
    expect(client.profileId).toBe("android-10944");
    expect(request).not.toHaveBeenCalled();
    await client.checkDevice();
    expect(onHealth).toHaveBeenLastCalledWith({ protocolState: "ok", deviceState: "ready" });
    expect(JSON.stringify(onHealth.mock.calls)).not.toContain("device-1");
});
