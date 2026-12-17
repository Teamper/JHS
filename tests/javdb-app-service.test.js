import { test, expect, vi } from "vitest";
import { JhsError } from "../src/core/jhs-error.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { JavDbAppService } from "../src/services/javdb-app-service.js";

function setup(diagnostics) {
    const scope = new LifecycleScope("root"), settings = new EventTarget();
    let enabled = "yes";
    settings.snapshot = () => ({ enableJavDbApp: enabled });
    settings.set = vi.fn(async (_, value) => { enabled = value; });
    const app = {
        listReviews: vi.fn(async () => [{ id: "review" }]),
        session: { status: vi.fn(async () => ({ loggedIn: true })) },
        movies: {
            resolveMovie: vi.fn(async () => ({ movieId: "app-id" })),
            getDetail: vi.fn(async () => ({ id: "app" })),
            listMagnets: vi.fn(async () => [{ hash: "app-magnet" }]),
        },
    };
    const integrations = { getAdapter: vi.fn(() => app) };
    const service = new JavDbAppService({ settings, scope, integrations, diagnostics });
    const web = {
        listReviews: vi.fn(async () => []),
        resolveMovie: vi.fn(async () => ({ movieId: "web-id" })),
        getDetail: vi.fn(async () => ({ id: "web" })),
        listMagnets: vi.fn(async () => [{ hash: "web-magnet" }]),
    };
    return { scope, settings, service, app, web, integrations, reader: service.withWeb(web), disable() {
        enabled = "no";
        settings.dispatchEvent(new CustomEvent("settings.changed", { detail: { names: ["enableJavDbApp"] } }));
    } };
}

test("disabled app leaves website requests independent of the device and account", async () => {
    const { reader, disable, integrations } = setup();
    disable();
    expect((await reader.listReviews({ movieId: "M" })).source).toBe("web");
    expect(await reader.getDetail({ movieId: "M" })).toEqual({ id: "web" });
    expect(integrations.getAdapter).not.toHaveBeenCalled();
});
test("fall back on the first page only, retain ten reviews per request", async () => {
    const { reader, app, web } = setup();
    expect((await reader.listReviews({ movieId: "M" }, { limit: 30 })).source).toBe("app");
    expect(app.listReviews.mock.calls[0][1].limit).toBe(10);
    app.listReviews.mockRejectedValue(new Error("offline"));
    await expect(reader.listReviews({ movieId: "M" }, { source: "app", page: 2 })).rejects.toThrow("offline");
    expect(web.listReviews).not.toHaveBeenCalled();
    expect((await reader.listReviews({ movieId: "M" })).source).toBe("web");
    await reader.listReviews({ movieId: "M" }, { source: "web", page: 2 });
    expect(app.listReviews).toHaveBeenCalledTimes(3);
});
test("disabling App aborts in-flight work and rejects late rows without switching source", async () => {
    const { reader, app, web, disable } = setup();
    app.listReviews.mockImplementation(async (_, { scope }) => {
        disable();
        expect(scope.signal.aborted).toBe(true);
        return [];
    });
    await expect(reader.listReviews({ movieId: "M" })).rejects.toMatchObject({ name: "AbortError" });
    expect(web.listReviews).not.toHaveBeenCalled();
});
test("movie fallback requires an account and leaves a valid web result alone", async () => {
    const { reader, app, web } = setup();
    expect(await reader.getDetail({})).toEqual({ id: "web" });
    expect(app.session.status).not.toHaveBeenCalled();
    web.getDetail.mockRejectedValue(new Error("offline"));
    expect(await reader.getDetail({})).toEqual({ id: "app" });
    app.session.status.mockResolvedValue({ loggedIn: false });
    await expect(reader.getDetail({})).rejects.toThrow("offline");
});


test("failed login leaves App disabled, successful login enables reads", async () => {
    const { app, service, settings, disable } = setup();
    disable();
    app.session.login = vi.fn().mockRejectedValueOnce(new Error("rejected")).mockResolvedValue({ loggedIn: true });
    await expect(service.login({})).rejects.toThrow("rejected");
    expect(settings.set).not.toHaveBeenCalled();
    await service.login({});
    expect(settings.set).toHaveBeenCalledWith("enableJavDbApp", "yes");
    expect(service.enabled).toBe(true);
});

test("preserves App error when web fallback fails with login or VIP restrictions", async () => {
    const { reader, app, web } = setup();
    app.listRelated = vi.fn().mockRejectedValue(new JhsError("TIMEOUT", "JavDB App 请求超时"));
    web.listRelated = vi.fn().mockRejectedValue(new JhsError("AUTH_REQUIRED", "JavDB 要求会员权限才能查看相关清单"));
    await expect(reader.listRelated({ movieId: "M1" })).rejects.toMatchObject({
        code: "AUTH_REQUIRED",
        message: "JavDB App 请求超时；回退网页失败：JavDB 要求会员权限才能查看相关清单",
        details: expect.objectContaining({ appCode: "TIMEOUT", appReason: "JavDB App 请求超时",
            attempts: [expect.objectContaining({ source: "app", code: "TIMEOUT" }), expect.objectContaining({ source: "web", code: "AUTH_REQUIRED" })] }),
    });
});

test("device check clears cooldown and reports the selected source", async () => {
    const diagnostics = { updateProvider: vi.fn() };
    const { service, reader, app } = setup(diagnostics);
    app.session.checkDevice = vi.fn();
    app.session.profileId = "android-10944";
    app.listReviews.mockRejectedValueOnce(new JhsError("RATE_LIMITED", ""));
    expect((await reader.listReviews({ movieId: "M" })).source).toBe("web");
    expect(diagnostics.updateProvider).toHaveBeenCalledWith("javdb.movie.reviews", expect.objectContaining({
        activeSource: "web", preferredSource: "app", lastCode: "RATE_LIMITED", consecutiveFailures: 1,
    }));
    await service.checkDevice();
    expect((await reader.listReviews({ movieId: "M" })).source).toBe("app");
    expect(app.session.status).not.toHaveBeenCalled();
});

test.each([["listReviews", "reviews"], ["listRelated", "related"]])("reports fallback and retries %s", async (method, capability) => {
    const { app, web, reader } = setup(), ref = { movieId: "M" };
    app[method] = vi.fn().mockRejectedValueOnce(new JhsError("RATE_LIMITED", "429")).mockResolvedValue([]);
    web[method] = vi.fn(async () => []);
    expect((await reader[method](ref)).fallbackUsed).toBe(true);
    expect((await reader[method](ref)).fallbackUsed).toBe(true);
    expect((await reader[method](ref, { source: "web" })).fallbackUsed).toBe(false);
    reader.resetAppCooldown("javdb.movie." + capability);
    const result = await reader[method](ref);
    expect(result.source).toBe("app");
    expect(result.fallbackUsed).toBe(false);
});

test.each([
    ["resolveMovie", { carNum: "FC2-123" }, { movieId: "app-id" }],
    ["getDetail", { movieId: "M1" }, { id: "app" }],
    ["listMagnets", { movieId: "M1" }, [{ hash: "app-magnet" }]],
])("falls back to App for %s on VIP_REQUIRED when enabled and logged in, else rethrows VIP_REQUIRED", async (method, ref, appResult) => {
    const { reader, app, web, disable } = setup();
    web[method].mockRejectedValue(new JhsError("VIP_REQUIRED", "JavDB 要求会员权限"));
    expect(await reader[method](ref)).toEqual(appResult);
    expect(app.movies[method]).toHaveBeenCalledTimes(1);

    app.session.status.mockResolvedValueOnce({ loggedIn: false });
    await expect(reader[method](ref)).rejects.toMatchObject({ code: "VIP_REQUIRED" });
    expect(app.movies[method]).toHaveBeenCalledTimes(1);

    disable();
    await expect(reader[method](ref)).rejects.toMatchObject({ code: "VIP_REQUIRED" });
    expect(app.movies[method]).toHaveBeenCalledTimes(1);
});

test("stops movie fallback immediately on INVALID_URL without consulting App", async () => {
    const { reader, app, web } = setup();
    web.getDetail.mockRejectedValue(new JhsError("INVALID_URL", "invalid"));
    await expect(reader.getDetail({ movieId: "bad" })).rejects.toMatchObject({ code: "INVALID_URL" });
    expect(app.session.status).not.toHaveBeenCalled();
    expect(app.movies.getDetail).not.toHaveBeenCalled();
});
