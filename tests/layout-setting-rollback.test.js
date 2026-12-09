import { expect, it, vi } from "vitest";
import jqueryFactory from "jquery";
import { JSDOM } from "jsdom";
import { SettingsService } from "../src/services/settings-service.js";
import { bindSettingControl } from "../src/ui/settings/setting-binding-controller.js";
import { applyLayoutRangeValue } from "../src/features/settings/setting-forms.js";
import { applyLayoutFromSettings } from "../src/services/layout-settings-service.js";
import { JavBusHostAdapter } from "../src/platform/hosts/javbus-host-adapter.js";
import { JavDbHostAdapter } from "../src/platform/hosts/javdb-host-adapter.js";

it("restores layout controls and host DOM when persistence rejects", async () => {
    const dom = new JSDOM('<div id="root"><input id="containerColumns" type="range"><span id="showContainerColumns"></span><input id="containerWidth" type="range"><span id="showContainerWidth"></span></div><div id="list"></div><div id="layout"></div>');
    const jq = jqueryFactory(dom.window), root = jq("#root"), stored = { setting: { containerColumns: 5, containerWidth: 100 } };
    const settings = new SettingsService({ get: async () => stored.setting, set: async () => { throw new Error("storage down"); } });
    const host = { locateListRoot: () => dom.window.document.querySelector("#list"), getListLayoutContainer: () => dom.window.document.querySelector("#layout") };
    await settings.load();
    const columns = bindSettingControl({ root, selector: "#containerColumns", key: "containerColumns", getValue: () => Number(root.find("#containerColumns").val()), setValue: value => applyLayoutRangeValue(root, host, "containerColumns", value), fallback: 5, settings });
    const width = bindSettingControl({ root, selector: "#containerWidth", key: "containerWidth", getValue: () => Number(root.find("#containerWidth").val()) + 70, setValue: value => applyLayoutRangeValue(root, host, "containerWidth", value), fallback: 100, settings });

    applyLayoutRangeValue(root, host, "containerColumns", 8);
    root.find("#containerColumns").trigger("change");
    applyLayoutRangeValue(root, host, "containerWidth", 85);
    root.find("#containerWidth").trigger("change");
    await Promise.all([ columns.flush(), width.flush() ]);

    expect(root.find("#containerColumns").val()).toBe("5");
    expect(root.find("#showContainerColumns").text()).toBe("5");
    expect(host.locateListRoot().style.gridTemplateColumns).toBe("repeat(5, minmax(0, 1fr))");
    expect(root.find("#containerWidth").val()).toBe("30");
    expect(root.find("#showContainerWidth").text()).toBe("100%");
    expect(host.getListLayoutContainer().style.minWidth).toBe("100%");
});

it.each([
    [JavBusHostAdapter, '<main class="container-fluid"><div class="row"><div class="masonry"></div></div></main>', "width", "minWidth"],
    [JavDbHostAdapter, '<section><div class="container"><div class="movie-list"></div></div></section>', "minWidth", "width"],
])("keeps form and runtime layout widths aligned for %s", async (HostAdapter, markup, property, unusedProperty) => {
    const dom = new JSDOM('<div id="root"><input id="containerColumns" type="range"><span id="showContainerColumns"></span><input id="containerWidth" type="range"><span id="showContainerWidth"></span></div>' + markup);
    const jq = jqueryFactory(dom.window), root = jq("#root");
    const hostAdapter = new HostAdapter(dom.window.document, dom.window.location);
    const list = hostAdapter.locateListRoot(), layout = hostAdapter.getListLayoutContainer();
    const snapshot = { containerColumns: 5, containerWidth: 85 };
    vi.stubGlobal("$", jq);
    try {
        for (const [mobile, width, columns] of [[true, "100%", 1], [false, "85%", 5]]) {
            applyLayoutRangeValue(root, hostAdapter, "containerColumns", snapshot.containerColumns, mobile);
            applyLayoutRangeValue(root, hostAdapter, "containerWidth", snapshot.containerWidth, mobile);
            expect(root.find("#showContainerColumns").text()).toBe("5");
            expect(root.find("#showContainerWidth").text()).toBe("85%");
            expect(list.style.gridTemplateColumns).toBe(`repeat(${columns}, minmax(0, 1fr))`);
            expect(layout.style[property]).toBe(width);
            expect(layout.style[unusedProperty]).toBe("");

            layout.style[property] = "";
            await applyLayoutFromSettings(snapshot, { hostAdapter, mobile });
            expect(layout.style[property]).toBe(width);
            expect(layout.style[unusedProperty]).toBe("");
        }
    } finally {
        vi.unstubAllGlobals();
        dom.window.close();
    }
});
