// @ts-check
import { mountEnhancementAction } from "./enhancement-actions.js";
import { normalizeCarNum } from "../../core/constants.js";
import { assertMovieStateEligible } from "../../core/movie-identity.js";
import { dismissActiveTooltip } from "../../core/tooltip-controller.js";
import { acquireButtonBusy } from "../../core/button-busy.js";
import { PRIVACY_KIND_ATTRIBUTE, PRIVACY_LABEL_ATTRIBUTE } from "../../contracts/privacy-targets.js";

/** @param {{host: Element, scope: import("../../core/lifecycle-scope.js").LifecycleScope, getRecord: () => any, state: any, events: Pick<import("../../core/event-bus.js").JhsEventBus, "on">, dialog: any, notifications: {ok: (message: string) => unknown}, report: (error: unknown) => void}} options */
export function mountMovieRemark({ host, scope, getRecord, state, events, dialog, notifications, report }) {
    const document = host.ownerDocument;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "jhs-btn jhs-btn--ghost";
    button.textContent = "编辑备注";
    mountEnhancementAction(host, button, scope);
    const hint = document.createElement("button");
    hint.type = "button";
    hint.className = "jhs-badge jhs-badge--neutral jhs-remark-badge";
    hint.setAttribute(PRIVACY_KIND_ATTRIBUTE, "title");
    hint.setAttribute(PRIVACY_LABEL_ATTRIBUTE, "编辑备注");
    hint.hidden = true;
    mountEnhancementAction(host, hint, scope, true);
    let loading = false;
    /** @type {number | null} */ let layer = null;
    scope.addCleanup(() => { if (layer !== null) dialog.close(layer); });
    const render = (/** @type {string} */ remark) => {
        if (hint.textContent === remark) return;
        dismissActiveTooltip(document, hint);
        hint.removeAttribute("data-tip");
        hint.textContent = remark;
        hint.hidden = !remark;
        if (remark) {
            hint.title = remark;
            hint.setAttribute("aria-label", `编辑备注：${remark}`);
        } else {
            hint.removeAttribute("title");
            hint.removeAttribute("aria-label");
        }
    };
    const carNum = normalizeCarNum(getRecord().carNum);
    let refreshRevision = 0;
    const refresh = async () => {
        const revision = ++refreshRevision;
        try {
            const current = await state.getState(carNum);
            if (!scope.disposed && revision === refreshRevision) render(current?.remark ?? "");
        } catch (error) { if (!scope.disposed) report(error); }
    };
    scope.addCleanup(events.on("car-state-changed", (/** @type {{scope?: string, carNums?: string[]}} */ change) => {
        if (!scope.disposed && (change.scope === "all" || (carNum && change.carNums?.includes(carNum)))) void refresh();
    }));
    void refresh();
    const openEditor = async (/** @type {Event} */ event) => {
        if (loading || layer !== null) return;
        const release = acquireButtonBusy(/** @type {HTMLButtonElement} */ (event.currentTarget));
        if (!release) return;
        loading = true;
        try {
            const target = getRecord();
            assertMovieStateEligible(target);
            const before = (await state.getState(target.carNum))?.remark || "";
            if (scope.disposed) return;
            /** @type {HTMLTextAreaElement} */ let field;
            /** @type {HTMLElement | null} */ let saveButton = null;
            let saving = false;
            layer = dialog.open({
                type: 1, title: "作品备注", skin: "jhs-confirm-actions", ui: { size: "sm", body: "scroll" },
                content: '<div class="jhs-form-dialog"><textarea class="jhs-textarea" aria-label="作品备注"></textarea><div class="jhs-toolbar"><button type="button" class="jhs-btn jhs-btn--ghost" data-jhs-remark-clear>清空备注</button></div></div>',
                btn: ["取消", "保存"],
                success: (/** @type {HTMLElement | {0: HTMLElement}} */ root) => {
                    const view = "0" in root ? root[0] : root;
                    field = /** @type {HTMLTextAreaElement} */ (view.querySelector("textarea"));
                    saveButton = view.querySelector(".layui-layer-btn1");
                    field.value = before;
                    field.addEventListener("keydown", event => {
                        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
                            event.preventDefault();
                            event.stopPropagation();
                            saveButton?.click();
                        }
                    });
                    view.querySelector("[data-jhs-remark-clear]")?.addEventListener("click", () => { field.value = ""; field.focus(); });
                },
                end: () => { layer = null; },
                btn2: async (/** @type {number} */ id) => {
                    if (scope.disposed || saving) return false;
                    const releaseSave = acquireButtonBusy(saveButton);
                    if (saveButton && !releaseSave) return false;
                    saving = true;
                    try {
                        const remark = field.value.trim();
                        if (remark !== before) {
                            const metadata = Object.fromEntries(Object.entries(target).filter(([, value]) =>
                                value != null && (typeof value !== "string" || value.trim())));
                            await state.patch(target.carNum, {}, { type: "detail-remark", record: { ...metadata, remark }, replaceMetadata: true });
                        }
                        if (layer === id && !scope.disposed) {
                            if (remark !== before) notifications.ok(remark ? "已保存备注" : "已清空备注");
                            dialog.close(id);
                        }
                    } catch (error) { if (layer === id && !scope.disposed) report(error); }
                    finally { saving = false; releaseSave?.(); }
                    return false;
                },
            });
        } catch (error) { if (!scope.disposed) report(error); }
        finally { loading = false; release(); }
    };
    scope.listen(button, "click", openEditor);
    scope.listen(hint, "click", openEditor);
}
