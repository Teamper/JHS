// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import $ from "jquery";
import { SettingsDraft } from "../src/ui/settings/settings-draft.js";
import { loadSettingForm, saveSettingForm } from "../src/features/settings/setting-forms.js";
import { SettingPlugin } from "../src/features/settings/settings-controller.js";
import { bindClick } from "../src/features/settings/settings-form-actions.js";

let draft;
afterEach(() => { draft?.dispose(); document.body.replaceChildren(); });
function mount() {
    document.body.innerHTML = '<section><div class="jhs-setting-row"><label class="jhs-setting-row__label">评论数</label><input id="reviewCount" type="number" value="20"></div><input id="live"><div id="reviewKeywordContainer"><div class="tag-box"></div><input class="keyword-input"></div><div id="filterKeywordContainer"><div class="tag-box"></div><input class="keyword-input"></div><textarea id="advanced-resource-json"></textarea><span id="settings-draft-status"></span><button id="saveBtn"></button></section>';
    const root = $("section"); draft = new SettingsDraft(root, { reviewCount: "#reviewCount" }); root.data("jhsSettingsDraft", draft);
    const values = { reviewCount: 20 }, deps = { jquery: $, settings: { snapshot: () => values, update: vi.fn(async fn => fn(values)) }, keywordRules: { saveReviewKeywords: vi.fn(async () => {}), saveTitleKeywords: vi.fn(async () => {}) }, events: { emit: vi.fn() } };
    return { root, deps, values };
}
function keyword(container, value) { const label = document.createElement("span"); label.className = "keyword-label"; label.dataset.keyword = value; label.textContent = value; document.querySelector(`${container} .tag-box`).append(label); }

it("tracks real differences, clears reverted fields, and excludes automatic settings", () => {
    const { root } = mount();
    $("#live").val("changed").trigger("input"); expect(draft.refresh().count).toBe(0);
    $("#reviewCount").val("30").trigger("input"); expect(draft.refresh().count).toBe(1);
    $("#reviewCount").val("20").trigger("input"); expect(draft.refresh().count).toBe(0);
    expect(root.find(".jhs-setting-save-hint")).toHaveLength(0);
});

it("counts keyword groups and distinguishes unapplied text from saved settings", () => {
    mount(); keyword("#reviewKeywordContainer", "one"); keyword("#reviewKeywordContainer", "two");
    $("#advanced-resource-json").val("unimported").trigger("input");
    expect(draft.refresh()).toEqual({ count: 2, pending: true });
    const submitted = draft.capture(); draft.commitKeywords(submitted, "review");
    expect(draft.refresh()).toEqual({ count: 1, pending: true });
    draft.commitPending("#advanced-resource-json", "unimported"); expect(draft.refresh().pending).toBe(false);
});

it("deduplicates, persists and removes the full keyword text directly in the draft", async () => {
    const { root, deps } = mount();
    root.find("#reviewKeywordContainer").append('<button class="add-tag-btn"></button>');
    Object.assign(deps, { document, movie: { providerOrigin: () => "", externalSiteOrigin: () => "" }, utilities: { q: vi.fn() } });
    deps.keywordRules.getReviewKeywords = async () => ["one ×  two"];
    deps.keywordRules.getTitleKeywords = async () => [];
    await loadSettingForm(deps, root);
    draft = root.data("jhsSettingsDraft");
    const input = root.find("#reviewKeywordContainer .keyword-input");
    input.val("one ×  two").trigger("input");
    root.find(".add-tag-btn").trigger("click");
    expect(root.find(".keyword-label")).toHaveLength(1);
    expect(draft.refresh()).toEqual({ count: 0, pending: false });
    input.val("more × words").trigger("input");
    root.find(".add-tag-btn").trigger("click");
    await saveSettingForm(deps, root);
    expect(deps.keywordRules.saveReviewKeywords).toHaveBeenCalledWith(["one ×  two", "more × words"]);
    root.find(".keyword-remove").first().trigger("click");
    expect(deps.utilities.q).not.toHaveBeenCalled();
    expect(root.find(".keyword-label").text().trim()).toBe("more × words");
    expect(draft.refresh().count).toBe(1);
});

it("syncs both settings bindings and the tag preview on reset and locks discard until rehydration settles", async () => {
    const { root } = mount();
    root.append('<div class="content-panel"><button class="jhs-reset-setting-group"></button><input id="highlightedTagNumber" value="4"><input id="highlightedTagColor" value="#ffffff"><span id="highlightedTagLabel"></span><input id="cloudToggle"></div><button id="discardSettingsBtn"></button>');
    const patch = vi.fn(async () => {}), session = { snapshot: () => ({ cloudToggle: false }), patch, discard: vi.fn() };
    const settingsRegistry = { list: () => [
        { key: "highlightedTagNumber", formSelector: "#highlightedTagNumber", defaultValue: 1 },
        { key: "highlightedTagColor", formSelector: "#highlightedTagColor", defaultValue: "#ce2222" },
        { key: "cloudToggle", defaultValue: false },
    ] };
    let finish;
    const owner = {
        jquery: $, document, getRuntimeService: () => ({}), logger: { error: vi.fn() }, notifications: { error: vi.fn() },
        _settingPanels: {}, _fullSettingBinding: { sync: vi.fn() }, _cloudSettingBinding: { sync: vi.fn() },
        getFormDependencies: () => ({ settingsRegistry, draftSettings: session, isActive: () => true }),
        hydrateSettingForm: vi.fn(() => new Promise(resolve => { finish = resolve; })), loadResourceSettings: vi.fn(async () => {}),
    };
    bindClick(owner, root);
    root.find(".jhs-reset-setting-group").trigger("click");
    await vi.waitFor(() => expect(owner._cloudSettingBinding.sync).toHaveBeenCalledWith({ cloudToggle: false }));
    expect(owner._fullSettingBinding.sync).toHaveBeenCalledOnce();
    expect(root.find("#highlightedTagLabel")[0].style.borderWidth).toBe("1px");
    const json = root.find("#advanced-resource-json").val("broken").attr("aria-invalid", "true");
    const discard = root.find("#discardSettingsBtn");
    discard.trigger("click").trigger("click");
    expect(session.discard).toHaveBeenCalledOnce();
    expect(owner.hydrateSettingForm).toHaveBeenCalledOnce();
    expect(discard.prop("disabled")).toBe(true);
    expect(json.val()).toBe("");
    expect(json.prop("readonly")).toBe(false);
    expect(json.attr("aria-invalid")).toBeUndefined();
    finish();
    await vi.waitFor(() => expect(discard.prop("disabled")).toBe(false));
});

it("saves a captured submission while retaining edits made during the asynchronous commit", async () => {
    const { root, deps, values } = mount(); let finish;
    deps.settings.update.mockImplementation(fn => new Promise(resolve => { finish = () => { fn(values); resolve(); }; }));
    $("#reviewCount").val("30").trigger("input");
    const saving = saveSettingForm(deps, root); await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    $("#reviewCount").val("40").trigger("input"); finish(); await saving;
    expect(values.reviewCount).toBe(30); expect(draft.refresh().count).toBe(1);
    $("#reviewCount").val("30").trigger("input"); expect(draft.refresh().count).toBe(0);
});

it("advances successful keyword groups independently when another group fails", async () => {
    const { root, deps } = mount(); keyword("#reviewKeywordContainer", "review"); keyword("#filterKeywordContainer", "title");
    deps.keywordRules.saveTitleKeywords.mockRejectedValue(new Error("synthetic failure"));
    await expect(saveSettingForm(deps, root)).rejects.toMatchObject({ partialFailure: true });
    expect(draft.refresh().count).toBe(1); expect(root.data("jhsDirtyReviewKeywords")).toBe(false); expect(root.data("jhsDirtyTitleKeywords")).toBe(true);
    expect(deps.keywordRules.saveReviewKeywords).toHaveBeenCalledWith(["review"]);
});

it("guards settings close once, leaves automatic changes intact, and blocks closing during save", async () => {
    const { root } = mount(); const instance = { root, id: 1, scope: { disposed: false } };
    const dialog = { close: vi.fn(), confirm: vi.fn(() => 7) }, plugin = Object.create(SettingPlugin.prototype);
    Object.assign(plugin, { document, _settingsDialog: instance, getRuntimeService: () => dialog, utils: { setupEscClose: vi.fn(), releaseEscClose: vi.fn() } });
    $("#reviewCount").val("30").trigger("input");
    await plugin.requestSettingsClose(instance); await plugin.requestSettingsClose(instance);
    expect(dialog.confirm).toHaveBeenCalledOnce(); expect(dialog.close).not.toHaveBeenCalled();
    const [, options, discard] = dialog.confirm.mock.calls[0]; expect(options.cancelText).toBe("继续编辑");
    options.end(); root.find("#saveBtn").data("jhsBusy", true); await plugin.requestSettingsClose(instance);
    expect(dialog.confirm).toHaveBeenCalledOnce(); expect(root.find("#settings-draft-status").text()).toContain("正在保存");
    root.find("#saveBtn").data("jhsBusy", false); discard(7); expect(dialog.close).toHaveBeenCalledWith(1);
});

it("does not revive disposed drafts when an old save completes", () => {
    mount(); const submitted = draft.capture(); draft.dispose(); draft.commitFields(submitted, ["reviewCount"]); draft.commitKeywords(submitted, "review");
    expect(draft.baseline).toEqual({ fields: {}, review: [], title: [] });
});

it("keeps the entire WebDAV draft when the URL changes during an external refresh and ignores late responses", async () => {
    const { root } = mount(); draft.dispose();
    root.append('<input id="webDavUrl" value="old"><input id="webDavUsername" value="old-user"><input id="webDavPassword" value="old-password">');
    draft = new SettingsDraft(root, { webDavUrl: "#webDavUrl", webDavUsername: "#webDavUsername", webDavPassword: "#webDavPassword" });
    root.data("jhsSettingsDraft", draft);
    let finish; const getProfile = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const instance = { root, scope: { disposed: false } }, plugin = Object.create(SettingPlugin.prototype);
    Object.assign(plugin, { _settingsDialog: instance, getRuntimeService: () => ({ getProfile }), notifications: { error: vi.fn() } });
    const syncing = plugin.syncFullConnection(instance);
    root.find("#webDavUrl").val("local").trigger("input"); finish({ url: "external", username: "external-user", password: "external-password" }); await syncing;
    expect(root.find("#webDavUrl").val()).toBe("local"); expect(root.find("#webDavUsername").val()).toBe("old-user"); expect(root.find("#webDavPassword").val()).toBe("old-password"); expect(draft.refresh().count).toBe(1);
    expect(root.data("jhsWebDavConnectionConflict")).toBe(true);
    expect(root.find("#jhs-webdav-connection-conflict").text()).not.toContain("password");
    const late = plugin.syncFullConnection(instance); instance.scope.disposed = true; finish({ url: "late", username: "late", password: "late" }); await late;
    expect(root.find("#webDavPassword").val()).toBe("old-password");
});

it("tracks clearing an edited resource JSON document so an empty config cannot silently pass validation", () => {
    const { root } = mount(); root.find("#advanced-resource-json").val("{}"); draft.commitPending("#advanced-resource-json", "{}");
    root.find("#advanced-resource-json").val("").trigger("input"); expect(draft.refresh()).toEqual({count:1,pending:true}); expect(root.data("jhsDirtyResourceJson")).toBe(true);
});

it("keeps hydrated cross-site connection and fallback origins through session events", async () => {
    const { root, deps, values } = mount();
    root.append('<input id="webDavUrl"><input id="webDavUsername"><input id="webDavPassword"><input id="javDbUrl"><input id="circuitBreakerThreshold"><input id="circuitBreakerCooldownSec"><textarea id="car-number-import"></textarea><select id="car-number-import-status"><option value="favorite">收藏</option></select>');
    Object.assign(values, { webDavUrl: "https://legacy.test", webDavUsername: "legacy", javDbUrl: "", circuitBreakerThreshold: 3, circuitBreakerCooldown: 60000 });
    const session = Object.assign(new EventTarget(), { settings: deps.settings, dirtyKeys: () => [] });
    root.data("jhsFullSettingsSession", session);
    Object.assign(deps, {
        document, movie: { providerOrigin: () => "", externalSiteOrigin: () => "https://default.test" },
        webdav: { getProfile: async () => ({ url: "https://shared.test", username: "shared", password: "secret" }) },
    });
    deps.keywordRules.getReviewKeywords = deps.keywordRules.getTitleKeywords = async () => [];
    await loadSettingForm(deps, root);
    draft = root.data("jhsSettingsDraft");
    session.dispatchEvent(new CustomEvent("settings.changed", { detail: { external: true, names: ["webDavUrl", "webDavUsername", "javDbUrl"] } }));
    expect(root.find("#webDavUrl").val()).toBe("https://shared.test");
    expect(root.find("#webDavUsername").val()).toBe("shared");
    expect(root.find("#javDbUrl").val()).toBe("https://default.test");
    expect(root.find("#circuitBreakerThreshold").attr("data-jhs-hydrated")).toBe("1");
    expect(root.find("#circuitBreakerCooldownSec").attr("data-jhs-hydrated")).toBe("1");
    root.find("#car-number-import").val("ABC-123").trigger("input");
    expect(draft.refresh()).toEqual({ count: 0, pending: false });
});

it("disables list highlighting without clearing its draft mode", async () => {
    const { root, deps, values } = mount();
    root.append('<input type="checkbox" id="enableFavoriteActresses"><select id="favoriteActressListHighlight"><option value="all">所有列表</option><option value="off">关闭列表高亮</option></select>');
    Object.assign(values, { enableFavoriteActresses: "no", favoriteActressListHighlight: "off" });
    Object.assign(deps, { document, movie: { externalSiteOrigin: () => "" }, utilities: { q: vi.fn() } });
    deps.keywordRules.getReviewKeywords = deps.keywordRules.getTitleKeywords = async () => [];
    await loadSettingForm(deps, root);
    draft = root.data("jhsSettingsDraft");
    const mode = root.find("#favoriteActressListHighlight");
    expect(mode.prop("disabled")).toBe(true);
    for (const checked of [true, false]) {
        root.find("#enableFavoriteActresses").prop("checked", checked).trigger("change");
        expect(mode.prop("disabled")).toBe(!checked);
        expect(mode.val()).toBe("off");
    }
});

function connectionForm() {
    const { root, deps, values } = mount();
    draft.dispose();
    root.append('<input id="webDavUrl" value="https://old.test"><input id="webDavUsername" value="old-user"><input type="password" id="webDavPassword" value="old-secret"><button id="testWebDavConnection"></button>');
    draft = new SettingsDraft(root, { webDavUrl: "#webDavUrl", webDavUsername: "#webDavUsername", webDavPassword: "#webDavPassword" });
    root.data("jhsSettingsDraft", draft);
    draft.connectionRevision = "first";
    const snapshot = { revision: "first", profile: { url: "https://old.test", username: "old-user", password: "old-secret" } };
    const webdav = {
        getProfile: vi.fn(async () => snapshot.profile),
        getProfileSnapshot: vi.fn(async () => structuredClone(snapshot)),
        testConnection: vi.fn(async () => {}),
        saveProfile: vi.fn(async (profile, apply) => {
            apply(values);
            snapshot.profile = profile;
            snapshot.revision = "local-save";
            return profile;
        }),
    };
    const external = { url: "https://external.test", username: "other-user", password: "other-secret" };
    const instance = { root, scope: { disposed: false } };
    const authorize = vi.fn((_event, _message, accept) => { change(); accept(); });
    const owner = {
        jquery: $, document, _settingPanels: {}, _settingsDialog: instance, getRuntimeService: () => webdav,
        getFormDependencies: () => ({ ...deps, webdav, utilities: { q: authorize }, scope: instance.scope, isActive: () => !instance.scope.disposed }),
        notifications: { info: vi.fn(), error: vi.fn(), ok: vi.fn() }, logger: { error: vi.fn() },
        syncFullConnection: SettingPlugin.prototype.syncFullConnection, activateSettingPanel: vi.fn(),
    };
    values.trustedLocalOrigins = ["https://old.test", "https://local.test", "https://external.test"];
    bindClick(owner, root);
    root.find("#saveBtn").prop("disabled", false).attr("data-jhs-settings-ready", "true");
    const refresh = () => owner.syncFullConnection(instance);
    const change = () => Object.assign(snapshot, { revision: "second", profile: external });
    const fields = () => [root.find("#webDavUrl").val(), root.find("#webDavUsername").val(), root.find("#webDavPassword").val()];
    return { root, webdav, external, snapshot, owner, refresh, change, fields, authorize };
}

it.each(["webDavUrl", "webDavUsername", "webDavPassword"])("blocks test and save for a conflicting %s until all fields are reloaded", async key => {
    const { root, webdav, external, refresh, change, fields } = connectionForm();
    root.find("#" + key).val("local").trigger("input");
    const before = fields();
    change();
    await refresh();
    expect(fields()).toEqual(before);
    expect(root.data("jhsWebDavConnectionConflict")).toBe(true);
    await root.find("#testWebDavConnection").triggerHandler("click");
    await root.find("#saveBtn").triggerHandler("click");
    expect(webdav.testConnection).not.toHaveBeenCalled();
    expect(webdav.saveProfile).not.toHaveBeenCalled();
    root.find("#jhs-webdav-connection-conflict button").first().trigger("click");
    await vi.waitFor(() => expect(fields()).toEqual(Object.values(external)));
    expect(draft.refresh().count).toBe(0);
    await root.find("#testWebDavConnection").triggerHandler("click");
    expect(webdav.testConnection).toHaveBeenCalledExactlyOnceWith(external, expect.anything());
});

it("keeps the entire local profile after explicit overwrite consent and saves only from the footer", async () => {
    const { root, webdav, refresh, change, fields } = connectionForm();
    root.find("#webDavUrl").val("https://local.test").trigger("input");
    change();
    await refresh();
    root.find("#jhs-webdav-connection-conflict button").last().trigger("click");
    await vi.waitFor(() => expect(root.data("jhsWebDavConnectionConflict")).toBeFalsy());
    expect(webdav.saveProfile).not.toHaveBeenCalled();
    expect(fields()).toEqual(["https://local.test", "old-user", "old-secret"]);
    await root.find("#saveBtn").triggerHandler("click");
    expect(webdav.saveProfile).toHaveBeenCalledExactlyOnceWith({ url: "https://local.test", username: "old-user", password: "old-secret" }, expect.any(Function));
    expect(draft.refresh().count).toBe(0);
    expect(draft.connectionRevision).toBe("local-save");
});

it("captures and saves a full profile even when only one WebDAV field is edited", async () => {
    const { root, webdav } = connectionForm();
    root.find("#webDavUsername").val("new-user").trigger("input");
    await root.find("#saveBtn").triggerHandler("click");
    expect(webdav.saveProfile).toHaveBeenCalledExactlyOnceWith({ url: "https://old.test", username: "new-user", password: "old-secret" }, expect.any(Function));
});

it.each(["testWebDavConnection", "saveBtn"])("checks the connection revision at %s even before the change event arrives", async action => {
    const { root, webdav, snapshot } = connectionForm();
    root.find("#webDavPassword").val("local").trigger("input");
    snapshot.revision = "external";
    await root.find("#" + action).triggerHandler("click");
    expect(root.data("jhsWebDavConnectionConflict")).toBe(true);
    expect(webdav.testConnection).not.toHaveBeenCalled();
    expect(webdav.saveProfile).not.toHaveBeenCalled();
});

it("replaces a clean WebDAV draft atomically and ignores change events for the same revision", async () => {
    const { root, external, refresh, change, fields } = connectionForm();
    change();
    await refresh();
    expect(fields()).toEqual(Object.values(external));
    expect(draft.refresh().count).toBe(0);
    root.find("#webDavUsername").val("mine").trigger("input");
    await refresh();
    expect(root.data("jhsWebDavConnectionConflict")).toBeFalsy();
    expect(fields()).toEqual(["https://external.test", "mine", "other-secret"]);
});

it("checks for a cross-tab change again after URL authorization before saving WebDAV", async () => {
    const { root, webdav, authorize } = connectionForm();
    root.find("#webDavUrl").val("https://new-origin.test").trigger("input");
    await root.find("#saveBtn").triggerHandler("click");
    expect(authorize).toHaveBeenCalledOnce();
    expect(root.data("jhsWebDavConnectionConflict")).toBe(true);
    expect(webdav.saveProfile).not.toHaveBeenCalled();
    expect(root.find("#webDavPassword").val()).toBe("old-secret");
});
