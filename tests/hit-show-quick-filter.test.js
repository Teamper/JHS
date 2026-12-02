import jqueryFactory from "jquery";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLiveList } from "./helpers/live-list.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { createIndexedMap } from "../src/core/storage-index.js";
import { initializeRuntimeConstants } from "../src/core/constants.js";

const windows = [], scopes = [];
afterEach(() => {
    scopes.splice(0).forEach(scope => scope.dispose());
    windows.splice(0).forEach(window => window.close());
    vi.unstubAllGlobals();
});

function loadRealListPage({ carList = [] } = {}) {
    const dom = new JSDOM('<div class="movie-list"></div>', { url: "https://javdb.com/rankings/playback?p=daily&t=high_score" }), $ = jqueryFactory(dom.window);
    windows.push(dom.window);
    for (const name of ["window", "document", "Node", "Element", "HTMLElement", "localStorage", "MutationObserver"]) {
        vi.stubGlobal(name, name === "window" ? dom.window : dom.window[name]);
    }
    vi.stubGlobal("$", $);
    dom.window.isListPage = true;
    initializeRuntimeConstants(dom.window.location);
    const scope = new LifecycleScope("ranking:quick-filter");
    scopes.push(scope);
    const list = createLiveList(dom.window, $, scope, {
        settings: { translateTitle: "no" }, carMap: createIndexedMap(carList, "carNum"),
    });
    return { dom, $, ...list };
}

/** markDataListHtml 的同构卡片（热播页真实 DOM 结构）。 */
const hitShowCard = (id, carNum, title = "测试标题") => `
    <div class="item" id="${id}">
        <a href="/v/${id}" class="box" title="${title}">
            <div class="cover"><img src="https://c0.jdbstatic.com/thumbs/a.jpg" alt=""></div>
            <div class="video-title"><strong>${carNum}</strong> ${title}</div>
            <div class="meta">2026-08-16</div>
        </a>
    </div>`;

describe("hit-show quick filter pipeline (List Feature)", () => {
    it("isolates the quick filter arrow navigation from host page shortcuts", async () => {
        const { dom, controller, $ } = loadRealListPage(), hostKeys = [];
        dom.window.document.body.addEventListener("keydown", event => hostKeys.push(event.key));
        await controller.start();
        const tab = dom.window.document.querySelector('[role="tab"][data-jhs-filter="waitCheck"]');
        tab.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", keyCode: 39, bubbles: true, cancelable: true }));
        expect($('.jhs-segmented__item[aria-selected="true"]').text()).toBe("收藏");
        expect(hostKeys).toEqual([]);
    });
    it("marks a downloaded ranking item and routes it to the downloaded tab only", async () => {
        const { dom, plugin, controller, $ } = loadRealListPage({ carList: [ { carNum: "ABC-123", stateFlags: { downloaded: true } } ] });
        const container = dom.window.document.querySelector(".movie-list");
        container.innerHTML = hitShowCard("a1", "ABC-123", "已下载片") + hitShowCard("a2", "XYZ-999", "未处理片");
        await controller.start();
        const downloaded = $("#a1"), pending = $("#a2");
        expect(JSON.parse(downloaded.attr("data-jhs-flags"))).toMatchObject({ downloaded: true });
        expect(JSON.parse(pending.attr("data-jhs-flags"))).toMatchObject({ downloaded: false });
        expect(dom.window.document.querySelector("#jhs-quick-filter")).not.toBeNull();
        expect(downloaded.css("display")).toBe("none");
        expect(pending.css("display")).not.toBe("none");
        await plugin.setQuickFilter("hasDown");
        expect(downloaded.css("display")).not.toBe("none");
        expect(pending.css("display")).toBe("none");
        await plugin.setQuickFilter("all");
        expect(downloaded.css("display")).not.toBe("none");
        expect(pending.css("display")).not.toBe("none");
        await plugin.setQuickFilter("waitCheck");
        expect(downloaded.css("display")).toBe("none");
        expect(pending.css("display")).not.toBe("none");
    });
});
