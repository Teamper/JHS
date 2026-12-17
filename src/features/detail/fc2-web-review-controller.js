// @ts-check

/** @typedef {import("../../services/javdb-web-review-service.js").ReviewView} ReviewView */
/** @typedef {import("../../integrations/javdb/web-review.js").ReviewAction} ReviewAction */
/** @typedef {import("../../services/javdb-app-service.js").JavDbAppService} JavDbAppService */

/** @param {string | null} appState @returns {ReviewView} */
function toAppReviewView(appState) {
    const status = appState === "want" ? "want_watch" : appState === "watched" ? "watched" : "unmarked";
    const actions = status === "watched" ? /** @type {ReviewAction[]} */ (["want", "unwatch"]) : /** @type {ReviewAction[]} */ (["want", "watch"]);
    return { status, score: null, hasComment: false, scoreRequired: false, actions };
}

/** @param {{root: HTMLElement, movie: import("../../integrations/javdb/web-review.js").ReviewMovie, service: import("../../services/javdb-web-review-service.js").JavDbWebReviewService, scope: import("../../core/lifecycle-scope.js").LifecycleScope, javdbApp?: JavDbAppService, dialog: import("../../platform/userscript/layer-dialog-adapter.js").LayerDialogAdapter, ui: import("../../services/dom-ui-service.js").DomUiService, notifications: any}} options */
export function mountFc2WebReview({ root, movie, service, scope, javdbApp, dialog, ui, notifications }) {
    const doc = root.ownerDocument;
    const win = /** @type {Window} */ (doc.defaultView);
    /** @param {string} label @param {string} action */
    const button = (label, action) => {
        const element = doc.createElement("button");
        element.type = "button";
        element.className = "jhs-btn jhs-btn--secondary";
        element.textContent = label;
        element.dataset.jhsAction = action;
        return element;
    };
    const want = button("JavDB 想看", "javdb-want");
    const watched = button("JavDB 看过", "javdb-watched");
    const refresh = button("读取 JavDB 状态…", "javdb-review-refresh");
    const login = doc.createElement("a");
    login.className = "jhs-btn jhs-btn--secondary";
    login.textContent = "登录 JavDB 网页";
    login.href = new URL("/login", win.location.origin).href;
    login.target = "_blank";
    login.rel = "noopener noreferrer";
    /** @type {ReviewView | null} */
    let state = null;
    /** @type {number | null} */
    let childDialog = null;
    let loading = false, submitting = false, pending = false;
    let appMode = false, vipHidden = false;
    /** @type {string | null | undefined} */
    let appRevision;

    scope.addCleanup(() => { if (childDialog !== null) dialog.close(childDialog); });

    function renderActions() {
        if (!state) return;
        const wanted = state.status === "want_watch", hasWatched = state.status === "watched";
        want.textContent = wanted ? "JavDB 已想看" : "JavDB 想看";
        want.setAttribute("aria-pressed", String(wanted));
        if (appMode) want.title = wanted ? "取消 JavDB 想看" : "标记 JavDB 想看";
        else want.removeAttribute("title");
        want.disabled = submitting || !state.actions.includes("want");
        watched.textContent = hasWatched ? "JavDB 已看过" : "JavDB 看过";
        watched.setAttribute("aria-pressed", String(hasWatched));
        watched.title = hasWatched ? "取消 JavDB 看过" : "标记 JavDB 看过";
        watched.disabled = submitting || !state.actions.includes(hasWatched ? "unwatch" : "watch");
        if (root.firstChild !== want) root.replaceChildren(want, watched);
    }

    /** @param {string} message */
    function renderRefresh(message) {
        refresh.textContent = message;
        refresh.disabled = loading;
        root.replaceChildren(refresh);
    }

    /** @param {unknown} error */
    function renderError(error) {
        state = null;
        const code = /** @type {{code?: string}} */ (error)?.code;
        if (code === "AUTH_REQUIRED") { renderRefresh("登录后刷新"); root.prepend(login); }
        else if (code === "VIP_REQUIRED") renderRefresh("需要 JavDB 会员权限");
        else renderRefresh("JavDB 状态读取失败，重试");
    }

    function hideVipActions() {
        appMode = false;
        appRevision = undefined;
        vipHidden = true;
        state = null;
        root.replaceChildren();
    }

    /** @param {ReviewView} appView */
    function applyAppView(appView) {
        appMode = true;
        vipHidden = false;
        state = appView;
        renderActions();
    }

    async function readAppView() {
        if (!javdbApp?.enabled) return null;
        const status = await javdbApp.status();
        if (scope.disposed || !status?.loggedIn) return null;
        const current = await javdbApp.movieState(movie.movieId, scope);
        if (scope.disposed) return null;
        appRevision = status.revision;
        return toAppReviewView(current);
    }

    async function tryAppFallback() {
        try {
            const appView = await readAppView();
            if (scope.disposed) return true;
            if (!appView) return false;
            applyAppView(appView);
            return true;
        } catch (appError) {
            if (scope.disposed) return true;
            if (/** @type {{code?: string}} */ (appError)?.code === "AUTH_REQUIRED") return false;
            vipHidden = false;
            loading = false;
            renderError(appError);
            return true;
        }
    }

    async function read() {
        if (scope.disposed || loading || submitting || childDialog !== null) return;
        pending = false;
        loading = true;
        if (!state && !vipHidden) renderRefresh("读取 JavDB 状态…");
        try {
            if (appMode) {
                if (await tryAppFallback()) return;
                appMode = false;
                appRevision = undefined;
            }
            const current = await service.read(movie, { scope });
            if (scope.disposed) return;
            appMode = false;
            vipHidden = false;
            appRevision = undefined;
            state = current;
            renderActions();
        } catch (error) {
            if (scope.disposed) return;
            if (/** @type {{code?: string}} */ (error)?.code === "VIP_REQUIRED") {
                if (!(await tryAppFallback()) && !scope.disposed) hideVipActions();
                return;
            }
            vipHidden = false;
            loading = false;
            renderError(error);
        } finally { loading = false; }
    }

    /** @param {ReviewAction} action @param {ReviewView} expected @param {number} [score] */
    async function submit(action, expected, score) {
        if (scope.disposed || submitting || loading || state !== expected) return;
        submitting = true;
        renderActions();
        let appMutated = false;
        try {
            if (appMode && javdbApp) {
                const status = action === "want" ? "want" : "watched";
                const checked = action === "want" ? expected.status !== "want_watch" : action === "watch";
                await javdbApp.setState({ movieId: movie.movieId, status, checked, revision: appRevision }, scope);
                appMutated = true;
                if (scope.disposed) return;
                const appView = await readAppView();
                if (scope.disposed) return;
                if (!appView) { hideVipActions(); return; }
                state = appView;
                return;
            }
            const result = await service.update(movie, { action, expected, score }, { scope });
            if (scope.disposed) return;
            if (result.outcome === "pending") {
                state = null;
                pending = true;
                renderRefresh("JavDB 待确认，刷新状态");
                return;
            }
            state = result.state ?? null;
            if (result.outcome === "changed") notifications.info("JavDB 网页账号或观影状态已变化，请核对后操作");
            if (result.outcome === "rejected") notifications.error("JavDB 未接受这次操作");
        } catch (error) {
            if (scope.disposed) return;
            if (appMode) {
                const code = /** @type {{code?: string}} */ (error)?.code;
                notifications.error(error instanceof Error && error.message ? error.message : "JavDB App 标记失败，请重试");
                if (code === "AUTH_REQUIRED") {
                    appMode = false;
                    appRevision = undefined;
                    state = null;
                    renderRefresh("JavDB App 登录已失效，重试");
                } else if (appMutated) {
                    state = null;
                    pending = true;
                    renderRefresh("JavDB 待确认，刷新状态");
                }
            } else {
                renderError(error);
            }
        } finally {
            submitting = false;
            if (!scope.disposed) renderActions();
        }
    }

    /** @param {ReviewView} expected */
    function confirmUnwatch(expected) {
        const effects = [expected.score === null ? "" : "评分（" + expected.score + " 分）", expected.hasComment ? "短评" : ""].filter(Boolean);
        const message = effects.length ? "取消 JavDB 看过会删除这条评价中的" + effects.join("和") + "。" : "取消 JavDB 看过？";
        childDialog = dialog.confirm(message, { tone: "danger", confirmText: "取消看过", end: () => { childDialog = null; } }, id => {
            dialog.close(id);
            void submit("unwatch", expected);
        });
    }

    /** @param {ReviewView} expected */
    function chooseScore(expected) {
        const content = '<label class="jhs-form-field"><span class="jhs-form-label">评分</span><select class="jhs-field jhs-select-source" required>'
            + '<option value="">请选择评分</option><option value="1">1 分</option><option value="2">2 分</option>'
            + '<option value="3">3 分</option><option value="4">4 分</option><option value="5">5 分</option></select></label>';
        childDialog = dialog.open({
            type: 1, title: "标记 JavDB 看过", content, skin: "jhs-confirm-actions",
            ui: { size: "sm", body: "scroll" }, btn: ["取消", "标记看过"],
            end: () => { childDialog = null; },
            btn2: (/** @type {number} */ id, /** @type {Element} */ layer) => {
                const fields = ui.jquery(layer);
                const score = Number(fields.find("select").val());
                if (!score) {
                    notifications.error("请选择评分");
                    fields.find('[role="combobox"]').trigger("focus");
                    return false;
                }
                dialog.close(id);
                void submit("watch", expected, score);
                return false;
            },
        });
    }

    scope.listen(want, "click", () => { if (state?.actions.includes("want") && childDialog === null) void submit("want", state); });
    scope.listen(watched, "click", () => {
        if (!state || loading || submitting || childDialog !== null) return;
        if (state.status === "watched") confirmUnwatch(state);
        else if (state.scoreRequired && state.score === null) chooseScore(state);
        else void submit("watch", state);
    });
    scope.listen(refresh, "click", () => { void read(); });
    scope.listen(win, "focus", () => { if (!pending) void read(); });
    void read();
}
