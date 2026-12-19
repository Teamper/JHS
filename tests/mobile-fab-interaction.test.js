// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import $ from "jquery";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { mountEnhancementAction } from "../src/ui/detail/enhancement-actions.js";
import { ResponsiveShellController } from "../src/features/system/responsive-shell-controller.js";

let controller;
function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}
function mount() {
    window.isListPage = true;
    let committed = "default";
    const pending = [];
    const buttons = { activeSortMethod: () => committed, selectSortMethod: vi.fn(value => {
        const task = deferred(); pending.push(task);
        return task.promise.then(() => { committed = value; });
    }) };
    const labels = { all: "全部", favorite: "收藏" };
    const list = { activeQuickFilter: "all", getQuickFilterCatalog: () => ({ primary: ["all", "favorite"], secondary: [], labels, normalize: () => "all" }), syncQuickFilterUi() {} };
    controller = new ResponsiveShellController({ jquery: $, window, document, profile: {}, settings: { snapshot: () => ({ sortMethod: committed }) }, host: {}, state: {}, logger: { error: vi.fn() }, notifications: { error: vi.fn() }, capabilities: { listPage: list, listActions: buttons } });
    controller.mountBottomBar();
    const select = value => {
        $("#jhs-fab").trigger("click");
        $('[data-action="sort"]').trigger("click");
        $(`[data-jhs-sort="${value}"]`).trigger("click");
    };
    return { pending, select, buttons };
}
afterEach(() => { controller?.dispose(); document.body.innerHTML = ""; });

describe("responsive shell controls", () => {
    it.each(["historyBtn", "newVideoBtn", "top-right-box"])("keeps %s mounted without the identification button", id => {
        mount();
        document.body.insertAdjacentHTML("beforeend", `<div id="desktop-host"><button id="${id}">入口</button></div>
            <div id="jhs-page-commandbar"><div class="jhs-commandbar__left"></div><div class="jhs-commandbar__right"></div></div>`);
        const original = document.getElementById(id), commandbar = $("#jhs-page-commandbar");
        controller.collectCommandControls(commandbar);
        controller.collectCommandControls(commandbar);
        expect(commandbar.find(".jhs-commandbar__left > .jhs-commandbar__primary")).toHaveLength(1);
        expect(commandbar.find(".jhs-commandbar__primary").children()[0]).toBe(original);
        expect(original.isConnected).toBe(true);
    });
});

describe("mobile FAB interaction ownership", () => {
    it.each([
        [null, ".jhs-fab-menu-item"],
        ["quickFilter", ".jhs-mobile-filter-option"],
        ["sort", ".jhs-mobile-sort-option"],
    ])("keeps keyboard navigation and the close target for %s", (action, selector) => {
        mount(); $("#jhs-fab").trigger("click");
        if (action) $(`[data-action="${action}"]`).trigger("click");
        const items = (action ? $(selector).first().parent().find("button") : $(selector)).toArray(), scroll = vi.fn();
        items.forEach(item => { item.scrollIntoView = scroll; });
        const key = value => $(document.activeElement).trigger($.Event("keydown", { key: value }));
        key("End"); expect(document.activeElement).toBe(items.at(-1));
        key("ArrowDown"); expect(document.activeElement).toBe(items[0]);
        key("ArrowUp"); expect(document.activeElement).toBe(items.at(-1));
        key("Home"); expect(document.activeElement).toBe(items[0]);
        expect(scroll).toHaveBeenCalledTimes(4);
        expect(scroll).toHaveBeenLastCalledWith({ block: "nearest" });
        key("Escape");
        expect(document.activeElement).toBe(document.querySelector(action ? `[data-action="${action}"]` : "#jhs-fab"));
        expect($("#jhs-fab").attr("aria-expanded")).toBe(action ? "true" : "false");
    });

    it("makes the closed menu inert while preserving programmatic keyboard navigation", () => {
        mount();
        const menu = document.querySelector("#jhs-fab-menu");
        expect(menu.hasAttribute("inert")).toBe(true);
        expect([...menu.querySelectorAll("button")].every(button => button.tabIndex === -1)).toBe(true);
        $("#jhs-fab").trigger("click");
        expect(menu.hasAttribute("inert")).toBe(false);
        expect(menu.contains(document.activeElement)).toBe(true);
        document.body.tabIndex = -1;
        document.body.focus();
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        expect(menu.hasAttribute("inert")).toBe(true);
        expect(document.activeElement.id).toBe("jhs-fab");
        $("#jhs-fab").trigger("click");
        $(document.activeElement).trigger($.Event("keydown", { key: "Tab" }));
        expect(menu.hasAttribute("inert")).toBe(true);
    });

    it("closes on selection and leaves a subsequently opened filter and its focus intact", async () => {
        const { select, pending } = mount();
        select("date");
        expect($("#jhs-fab").attr("aria-expanded")).toBe("false");
        $("#jhs-fab").trigger("click"); $('[data-action="quickFilter"]').trigger("click");
        const focused = document.activeElement;
        pending[0].resolve();
        await vi.waitFor(() => expect($('[data-action="sort"]').text()).toBe("排序：时间"));
        expect($("#jhs-fab-menu").hasClass("jhs-fab-filter-open")).toBe(true);
        expect(document.activeElement).toBe(focused);
    });

    it("does not let an older rejection undo or report over the latest sort", async () => {
        const { select, pending } = mount();
        select("date"); select("rateCount");
        pending[1].resolve();
        await vi.waitFor(() => expect($('[data-action="sort"]').text()).toBe("排序：评价人数"));
        pending[0].reject(new Error("old failure")); await new Promise(resolve => setTimeout(resolve, 0));
        expect($('[data-jhs-sort="rateCount"]').attr("aria-checked")).toBe("true");
        expect(controller.services.notifications.error).not.toHaveBeenCalled();
    });

    it("rolls the latest failure back to committed state without changing another menu", async () => {
        const { select, pending } = mount();
        select("date"); $("#jhs-fab").trigger("click"); $('[data-action="quickFilter"]').trigger("click");
        const focused = document.activeElement;
        pending[0].reject(new Error("save failure"));
        await vi.waitFor(() => expect(controller.services.notifications.error).toHaveBeenCalledOnce());
        expect($('[data-jhs-sort="default"]').attr("aria-checked")).toBe("true");
        expect($("#jhs-fab-menu").hasClass("jhs-fab-filter-open")).toBe(true);
        expect(document.activeElement).toBe(focused);
    });

    it.each(["dispose", "unmountBottomBar"])("ignores sort feedback after %s", async method => {
        const { select, pending } = mount(); select("date");
        controller[method](); pending[0].reject(new Error("stale failure"));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(controller.services.notifications.error).not.toHaveBeenCalled();
        expect(document.querySelector("#jhs-fab-menu")).toBeNull();
    });
});

it("keeps the original history wrapper for commandbar disposal", () => {
    mount();
    document.body.insertAdjacentHTML("beforeend", '<div class="historyBtnBox"><button id="historyBtn">鉴定记录</button></div><div id="jhs-page-commandbar"><div class="jhs-commandbar__left"></div><div class="jhs-commandbar__right"></div></div>');
    const wrapper = document.querySelector(".historyBtnBox"), button = document.querySelector("#historyBtn");
    controller.collectCommandControls($("#jhs-page-commandbar"));
    expect(wrapper.isConnected).toBe(true);
    expect(wrapper.matches(":empty")).toBe(true);
    controller.dispose();
    expect(wrapper.firstElementChild).toBe(button);
});

it("gives grouped detail and mobile batch menu buttons a consistent ghost variant", async () => {
    mount();
    const scope = new LifecycleScope("enhancement-menu"), host = document.createElement("main");
    document.body.append(host);
    const group = document.createElement("div");
    group.innerHTML = '<button class="jhs-btn jhs-btn--secondary">资料</button><button class="jhs-btn jhs-btn--secondary">打开</button>';
    mountEnhancementAction(host, group, scope);
    expect(group.classList.contains("jhs-enhancement-menu-group")).toBe(true);
    expect(group.querySelectorAll(".jhs-btn--ghost[role=menuitem]")).toHaveLength(2);
    expect(group.querySelector(".jhs-btn--secondary")).toBeNull();
    controller.getPageActions = async () => [{ id: "list-copy", label: "复制番号", group: "batch", enabled: true }];
    const menu = $("#jhs-fab-menu");
    if (!menu.find(".jhs-mobile-batch-menu").length) menu.append('<div class="jhs-mobile-batch-menu"></div>');
    await controller.refreshPageActions(menu, controller._fabGeneration);
    expect(menu.find(".jhs-mobile-batch-menu button.jhs-btn--ghost")).toHaveLength(2);
    expect(menu.find("[data-jhs-batch-action]").text()).toBe("复制番号");
    scope.dispose();
});

describe("mobile FAB placement safe-area, performance and lifecycle", () => {
    it("uses computed bottom offset including env(safe-area-inset-bottom) and ignores rotation skew", () => {
        const prevInnerWidth = window.innerWidth;
        const prevInnerHeight = window.innerHeight;
        const prevGetComputedStyle = window.getComputedStyle;
        const prevRaf = window.requestAnimationFrame;
        Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
        Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
        window.requestAnimationFrame = () => 1;
        try {
            mount();
            const fab = document.getElementById("jhs-fab");
            Object.defineProperty(fab, "offsetWidth", { value: 56, configurable: true });
            Object.defineProperty(fab, "offsetHeight", { value: 56, configurable: true });
            // Simulate rotated bounding rect larger than 56x56.
            fab.getBoundingClientRect = () => ({ left: 302, right: 382, top: 718, bottom: 798, width: 80, height: 80, x: 302, y: 718, toJSON() {} });
            const toggle = document.createElement("button");
            toggle.className = "jhs-panel-toggle jhs-related-toggle";
            toggle.getBoundingClientRect = () => ({ left: 260, right: 370, top: 704, bottom: 748, width: 110, height: 44, x: 260, y: 704, toJSON() {} });
            document.body.append(toggle);
            window.getComputedStyle = (el) => {
                const base = prevGetComputedStyle.call(window, el);
                if (el === fab) {
                    return {
                        getPropertyValue: (name) => name === "bottom" ? "58px" : name === "right" ? "20px" : name === "left" ? "auto" : base.getPropertyValue(name),
                        width: "56px",
                        height: "56px",
                    };
                }
                return {
                    getPropertyValue: (name) => name === "--jhs-fab-size" ? "56px" : name === "--jhs-fab-offset" ? "24px" : name === "--jhs-space-5" ? "20px" : base.getPropertyValue(name),
                    visibility: "visible",
                    pointerEvents: "auto",
                };
            };
            controller.startFabPlacement(fab, document.getElementById("jhs-fab-menu"));
            // Toggle bottom=748 overlaps actual resting FAB top=844-58-56=730 (token-only 764 would miss it).
            expect(fab.getAttribute("data-jhs-fab-dock")).toBe("left");
        } finally {
            window.getComputedStyle = prevGetComputedStyle;
            window.requestAnimationFrame = prevRaf;
            Object.defineProperty(window, "innerWidth", { value: prevInnerWidth, configurable: true });
            Object.defineProperty(window, "innerHeight", { value: prevInnerHeight, configurable: true });
        }
    });

    it("tracks JHS obstacle containers incrementally without scanning off-screen cards or hidden menus", () => {
        const prevInnerWidth = window.innerWidth;
        const prevInnerHeight = window.innerHeight;
        const prevRaf = window.requestAnimationFrame;
        const prevIO = window.IntersectionObserver;
        const prevMO = window.MutationObserver;
        Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
        Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
        let rafCallback = null;
        window.requestAnimationFrame = (cb) => { rafCallback = cb; return 1; };
        const observed = new Set();
        const ioInstances = [];
        class MockIO {
            constructor(cb) { this.cb = cb; this.disconnected = false; ioInstances.push(this); }
            observe(el) { observed.add(el); }
            unobserve(el) { observed.delete(el); }
            disconnect() { this.disconnected = true; observed.clear(); }
            trigger(entries) { this.cb(entries, this); }
        }
        const moInstances = [];
        class MockMO {
            constructor(cb) { this.cb = cb; this.disconnected = false; moInstances.push(this); }
            observe() {}
            disconnect() { this.disconnected = true; }
            trigger(records) { this.cb(records, this); }
        }
        window.IntersectionObserver = MockIO;
        window.MutationObserver = MockMO;
        try {
            const counts = { toolContainer: 0, menuButton: 0, qsa: 0 };
            for (let i = 0; i < 40; i++) {
                const tools = document.createElement("div");
                tools.className = "jhs-cover-tools";
                tools.getBoundingClientRect = () => {
                    counts.toolContainer++;
                    return i === 0
                        ? { left: 220, right: 370, top: 750, bottom: 794, width: 150, height: 44, x: 220, y: 750, toJSON() {} }
                        : { left: 220, right: 370, top: 1500 + i * 200, bottom: 1544 + i * 200, width: 150, height: 44, x: 220, y: 1500 + i * 200, toJSON() {} };
                };
                const menu = document.createElement("div");
                menu.className = "jhs-card-menu";
                const hiddenBtn = document.createElement("button");
                hiddenBtn.getBoundingClientRect = () => {
                    counts.menuButton++;
                    return { left: 220, right: 320, top: 750, bottom: 794, width: 100, height: 44, x: 220, y: 750, toJSON() {} };
                };
                menu.append(hiddenBtn);
                tools.append(menu);
                document.body.append(tools);
            }
            mount();
            const fab = document.getElementById("jhs-fab");
            const setAttrSpy = vi.spyOn(fab, "setAttribute");
            const removeAttrSpy = vi.spyOn(fab, "removeAttribute");
            const qsaSpy = vi.spyOn(document, "querySelectorAll").mockImplementation((selector) => {
                counts.qsa++;
                return Document.prototype.querySelectorAll.call(document, selector);
            });
            controller.startFabPlacement(fab, document.getElementById("jhs-fab-menu"));
            const activeIO = ioInstances.at(-1);
            const activeMO = moInstances.at(-1);
            expect(observed.size).toBe(40);
            expect(counts.qsa).toBe(1);
            // Reset spies after initial mount.
            counts.qsa = 0;
            counts.toolContainer = 0;
            setAttrSpy.mockClear();
            removeAttrSpy.mockClear();
            // Simulate only card 0 intersecting viewport.
            const firstTools = document.querySelector(".jhs-cover-tools");
            activeIO.trigger([{ target: firstTools, isIntersecting: true }]);
            rafCallback?.();
            expect(counts.qsa).toBe(0);
            expect(counts.toolContainer).toBe(1);
            expect(counts.menuButton).toBe(0);
            // Redundant scroll with no layout change produces zero DOM attribute writes.
            setAttrSpy.mockClear();
            removeAttrSpy.mockClear();
            window.dispatchEvent(new Event("scroll"));
            rafCallback?.();
            expect(setAttrSpy).not.toHaveBeenCalled();
            expect(removeAttrSpy).not.toHaveBeenCalled();
            // Dynamic insert registers new toolbar without full doc scan.
            const added = document.createElement("div");
            added.className = "jhs-cover-tools";
            document.body.append(added);
            activeMO.trigger([{ target: document.body, addedNodes: [added], removedNodes: [] }]);
            expect(observed.has(added)).toBe(true);
            expect(counts.qsa).toBe(0);
            // Dynamic removal unobserves it.
            added.remove();
            activeMO.trigger([{ target: document.body, addedNodes: [], removedNodes: [added] }]);
            expect(observed.has(added)).toBe(false);
            // Dispose disconnects both observers.
            qsaSpy.mockRestore();
            controller.stopFabPlacement();
            expect(activeIO.disconnected).toBe(true);
            expect(activeMO.disconnected).toBe(true);
        } finally {
            window.requestAnimationFrame = prevRaf;
            window.IntersectionObserver = prevIO;
            window.MutationObserver = prevMO;
            Object.defineProperty(window, "innerWidth", { value: prevInnerWidth, configurable: true });
            Object.defineProperty(window, "innerHeight", { value: prevInnerHeight, configurable: true });
        }
    });
});
