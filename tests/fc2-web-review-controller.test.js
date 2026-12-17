// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { JhsError } from "../src/core/jhs-error.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { mountFc2WebReview } from "../src/features/detail/fc2-web-review-controller.js";

const scopes = [];

afterEach(() => {
    scopes.splice(0).forEach(scope => scope.dispose());
    vi.restoreAllMocks();
    document.body.innerHTML = "";
});

function createHarness({ readImpl, updateImpl, javdbApp } = {}) {
    const scope = new LifecycleScope("fc2-web-review-controller-test");
    scopes.push(scope);
    const root = document.createElement("div");
    document.body.appendChild(root);
    const service = {
        read: vi.fn(readImpl ?? (async () => { throw new JhsError("VIP_REQUIRED", "JavDB 要求会员权限"); })),
        update: vi.fn(updateImpl ?? (async () => ({ outcome: "confirmed" }))),
    };
    const endCallbacks = new Map();
    const dialog = {
        confirm: vi.fn((_message, options, onConfirm) => {
            endCallbacks.set(1, options?.end);
            queueMicrotask(() => onConfirm(1));
            return 1;
        }),
        open: vi.fn(() => 2),
        close: vi.fn(id => {
            const end = endCallbacks.get(id);
            endCallbacks.delete(id);
            end?.();
        }),
    };
    const ui = { jquery: value => value };
    const notifications = { info: vi.fn(), error: vi.fn() };
    mountFc2WebReview({
        root, movie: { movieId: "fixture-id", carNum: "FC2-4995326" },
        service, scope, javdbApp, dialog, ui, notifications,
    });
    return { root, scope, service, javdbApp, dialog, notifications };
}

describe("FC2 web review controller VIP & App fallback", () => {
    it("switches to App mode on VIP_REQUIRED when enabled and logged in, supporting want/watched/unwatch", async () => {
        let appStatusValue = null;
        const javdbApp = {
            enabled: true,
            status: vi.fn(async () => ({ loggedIn: true, revision: "rev-1" })),
            movieState: vi.fn(async () => appStatusValue),
            setState: vi.fn(async ({ status, checked }) => {
                appStatusValue = checked ? status : null;
            }),
        };
        const { root, javdbApp: app, dialog } = createHarness({ javdbApp });

        await vi.waitFor(() => {
            expect(root.querySelector('[data-jhs-action="javdb-want"]')).not.toBeNull();
        });
        const want = () => /** @type {HTMLButtonElement} */ (root.querySelector('[data-jhs-action="javdb-want"]'));
        const watched = () => /** @type {HTMLButtonElement} */ (root.querySelector('[data-jhs-action="javdb-watched"]'));

        expect(want().textContent).toBe("JavDB 想看");
        expect(want().getAttribute("aria-pressed")).toBe("false");
        expect(watched().textContent).toBe("JavDB 看过");
        expect(watched().getAttribute("aria-pressed")).toBe("false");

        want().click();
        await vi.waitFor(() => expect(want().getAttribute("aria-pressed")).toBe("true"));
        expect(want().textContent).toBe("JavDB 已想看");
        expect(app.setState).toHaveBeenLastCalledWith({ movieId: "fixture-id", status: "want", checked: true, revision: "rev-1" }, expect.anything());

        want().click();
        await vi.waitFor(() => expect(want().getAttribute("aria-pressed")).toBe("false"));
        expect(app.setState).toHaveBeenLastCalledWith({ movieId: "fixture-id", status: "want", checked: false, revision: "rev-1" }, expect.anything());

        watched().click();
        await vi.waitFor(() => expect(watched().getAttribute("aria-pressed")).toBe("true"));
        expect(watched().textContent).toBe("JavDB 已看过");
        expect(app.setState).toHaveBeenLastCalledWith({ movieId: "fixture-id", status: "watched", checked: true, revision: "rev-1" }, expect.anything());

        watched().click();
        await vi.waitFor(() => expect(watched().getAttribute("aria-pressed")).toBe("false"));
        expect(dialog.confirm).toHaveBeenCalledTimes(1);
        expect(app.setState).toHaveBeenLastCalledWith({ movieId: "fixture-id", status: "watched", checked: false, revision: "rev-1" }, expect.anything());
    });

    it("clears the container silently on VIP_REQUIRED when App is absent, disabled or logged out", async () => {
        const absent = createHarness();
        await vi.waitFor(() => expect(absent.root.children).toHaveLength(0));
        expect(absent.root.textContent).toBe("");

        const disabledApp = { enabled: false, status: vi.fn(async () => ({ loggedIn: true })) };
        const disabled = createHarness({ javdbApp: disabledApp });
        await vi.waitFor(() => expect(disabled.root.children).toHaveLength(0));
        expect(disabledApp.status).not.toHaveBeenCalled();

        let loggedIn = false;
        const loggedOutApp = {
            enabled: true,
            status: vi.fn(async () => ({ loggedIn, revision: "rev-2" })),
            movieState: vi.fn(async () => "want"),
        };
        const loggedOut = createHarness({ javdbApp: loggedOutApp });
        await vi.waitFor(() => expect(loggedOutApp.status).toHaveBeenCalledTimes(1));
        expect(loggedOut.root.children).toHaveLength(0);
        expect(loggedOutApp.movieState).not.toHaveBeenCalled();

        // Focus does not flash a loading button while hidden, and recovers once App logs in.
        window.dispatchEvent(new Event("focus"));
        expect(loggedOut.root.children).toHaveLength(0);
        await vi.waitFor(() => expect(loggedOutApp.status).toHaveBeenCalledTimes(2));
        expect(loggedOut.root.children).toHaveLength(0);

        loggedIn = true;
        window.dispatchEvent(new Event("focus"));
        await vi.waitFor(() => expect(loggedOut.root.querySelector('[data-jhs-action="javdb-want"]')?.textContent).toBe("JavDB 已想看"));
    });

    it("keeps AUTH_REQUIRED and generic failure behavior unchanged", async () => {
        const auth = createHarness({
            readImpl: async () => { throw new JhsError("AUTH_REQUIRED", "请登录 JavDB 网页账号"); },
            javdbApp: { enabled: true, status: vi.fn(async () => ({ loggedIn: true })) },
        });
        await vi.waitFor(() => expect(auth.root.textContent).toContain("登录 JavDB 网页"));
        expect(auth.root.textContent).toContain("登录后刷新");

        const failed = createHarness({
            readImpl: async () => { throw new JhsError("TIMEOUT", "timeout"); },
        });
        await vi.waitFor(() => expect(failed.root.textContent).toContain("JavDB 状态读取失败，重试"));
    });

    it("keeps App buttons on UNSUPPORTED error and notifies on App mutation errors", async () => {
        const javdbApp = {
            enabled: true,
            status: vi.fn(async () => ({ loggedIn: true, revision: "rev-1" })),
            movieState: vi.fn(async () => "watched"),
            setState: vi.fn()
                .mockRejectedValueOnce(new JhsError("UNSUPPORTED", "本片已有评分或短评，请到原站确认后再取消标记"))
                .mockRejectedValueOnce(new JhsError("AUTH_REQUIRED", "App 账号已变化")),
        };
        const { root, notifications } = createHarness({ javdbApp });
        await vi.waitFor(() => expect(root.querySelector('[data-jhs-action="javdb-watched"]')?.getAttribute("aria-pressed")).toBe("true"));

        /** @type {HTMLButtonElement} */ (root.querySelector('[data-jhs-action="javdb-watched"]')).click();
        await vi.waitFor(() => expect(notifications.error).toHaveBeenCalledWith("本片已有评分或短评，请到原站确认后再取消标记"));
        expect(root.querySelector('[data-jhs-action="javdb-watched"]')?.getAttribute("aria-pressed")).toBe("true");

        /** @type {HTMLButtonElement} */ (root.querySelector('[data-jhs-action="javdb-want"]')).click();
        await vi.waitFor(() => expect(notifications.error).toHaveBeenCalledWith("App 账号已变化"));
        expect(root.querySelector('[data-jhs-action="javdb-review-refresh"]')?.textContent).toBe("JavDB App 登录已失效，重试");
    });
});
