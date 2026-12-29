// @ts-check

/** Connection consent is an instance-local editor, outside the portable settings map.
 * @param {any} root @param {any} dependencies */
export function mountOne115SyncPanel(root, dependencies) {
    const { one115Sync: service, draftSettings: session, scope } = dependencies;
    const anchor = root.find("#cloud-backup-panel");
    if (!service || !session?.registerEditor || !anchor.length || root.find("#one115-sync-panel").length) return;
    const panel = dependencies.jquery(`<section id="one115-sync-panel" class="jhs-setting-section">
        <header class="jhs-setting-section__header"><h3>115 云端自动同步</h3></header>
        <div class="jhs-setting-row jhs-setting-row--compact">
            <span class="jhs-setting-row__copy"><label for="one115SyncEnabled" class="jhs-setting-row__label">自动同步片库</label>
            <span class="jhs-setting-row__description">登录同一 115 账号，在 /JHS-同步 交换加密快照。首次合并前保留本机恢复点。保存后生效。</span></span>
            <div class="jhs-setting-row__control"><input id="one115SyncEnabled" type="checkbox" class="jhs-switch" role="switch" disabled></div>
        </div>
        <p class="jhs-setting-help" role="status" aria-live="polite"></p>
        <div class="jhs-toolbar"><button type="button" class="jhs-btn jhs-btn--secondary" disabled>立即同步</button>
        <a class="jhs-btn jhs-btn--secondary" href="https://115.com/" target="_blank" rel="noopener noreferrer">登录 115</a></div>
    </section>`);
    anchor.before(panel);
    const checkbox = panel.find("input"), run = panel.find("button"), message = panel.find("[role=status]");
    let applied = false, busy = false, revision = 0, initialized = false, saving = false;
    const capture = () => Boolean(checkbox.prop("checked"));
    const buttons = () => run.prop("disabled", busy || !applied || !capture() || saving);
    const error = () => message.text("无法确认 115 同步状态，请先登录并检查网络。");
    const render = async () => {
        const current = ++revision;
        const status = await service.status();
        if (scope.disposed || current !== revision) return;
        busy = status.busy;
        if (!initialized || !saving && capture() === applied && status.enabled !== applied) {
            initialized = true;
            applied = status.enabled;
            checkbox.prop("checked", applied).prop("disabled", false);
            session.registerEditor("one115Sync", {
                capture, validate() {}, error,
                restore() { checkbox.prop("checked", applied); buttons(); },
                async save(/** @type {boolean} */ enabled) {
                    scope.assertActive();
                    saving = true;
                    try {
                        if (enabled) await service.enable(scope);
                        else await service.disable();
                        applied = enabled;
                    } finally { saving = false; buttons(); }
                    if (!scope.disposed) void render().catch(error);
                },
            });
        }
        message.text(busy ? "正在同步…" : status.message || status.cleanupError || (!status.enabled ? "本机未开启" :
            status.lastSuccessAt ? "上次同步 " + new Date(status.lastSuccessAt).toLocaleString() : "等待首次同步"));
        buttons();
    };
    scope.listen(checkbox[0], "change", () => { buttons(); session.emit([]); });
    scope.listen(run[0], "click", () => { void service.syncNow().catch(error); });
    scope.listen(service, "status", () => { void render().catch(error); });
    void render().catch(error);
}
