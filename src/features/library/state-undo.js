// @ts-check
const labels = new Map([["favorite", "收藏"], ["blocked", "屏蔽"], ["watched", "已看"], ["downloaded", "已下载"]]);
const sources = new Set(["detail-state", "fc2-state", "list-card-state", "list-batch-state", "history-state", "new-video-batch-state", "history-batch-state"]);

/** Undo the specific local transaction, even when a later change has arrived.
 * @param {Document} doc @param {any} events @param {any} state @param {any} notifications
 * @param {import("../../core/lifecycle-scope.js").LifecycleScope} scope */
export function bindStateUndo(doc, events, state, notifications, scope) {
    if (!doc?.defaultView || doc.defaultView.top !== doc.defaultView || !events?.on) return;
    /** @type {any} */ let toast;
    const clear = () => { toast?.closeShow?.(); toast = null; };
    scope.addCleanup(clear);
    scope.addCleanup(events.on("car-state-changed", (/** @type {any} */ change, /** @type {any} */ event) => {
        if (scope.disposed || !event || !change?.transactionId || change.undoOf || !sources.has(change.activityType)) return;
        if (event.originId !== events.originId && (!events.pageOrigin || event.pageOrigin !== events.pageOrigin)) return;
        const fields = Object.keys(change.flagChanges || {});
        const label = fields.length === 1 && labels.get(fields[0]);
        const text = label ? (change.flagChanges[fields[0]] ? "已标记为「" : "已取消「") + label + "」" : `已更新 ${change.carNums.length} 部作品`;
        const node = doc.createElement("span"), action = doc.createElement("button");
        node.className = "jhs-toast__content";
        action.type = "button";
        action.className = "jhs-btn jhs-btn--secondary jhs-btn--sm";
        action.textContent = "撤销";
        node.append(text, action);
        clear();
        const current = toast = notifications.ok(text, { node, duration: 6500, gravity: "bottom", close: true, offset: { y: 68 } });
        action.onclick = async () => {
            if (scope.disposed || !current || toast !== current || action.disabled || !action.isConnected) return;
            action.disabled = true;
            clear();
            try {
                const result = await state.undoTransaction(change.transactionId);
                if (scope.disposed) return;
                if (result.conflicts.length) notifications.info(`已撤销 ${result.reverted.length} 项，保留 ${result.conflicts.length} 项后续更改`);
                else notifications.ok("已撤销");
            } catch {
                if (!scope.disposed) notifications.error("无法撤销，请查看操作记录");
            }
        };
    }));
}
