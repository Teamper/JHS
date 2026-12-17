// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { createLogPanel } from "../src/core/log-panel.js";
import { JHS_Z_INDEX } from "../src/core/theme.js";

afterEach(() => { document.body.replaceChildren(); localStorage.clear(); vi.useRealTimers(); });

function fixture(entries = [], actions = {}) {
    vi.useFakeTimers();
    localStorage.setItem("jhs_clog_expand", "yes");
    const scope = new LifecycleScope("log-panel");
    const model = { entries: () => entries, filter: () => "debug", clear: vi.fn(), changeFilter: vi.fn(), ...actions };
    const panel = createLogPanel(scope, model);
    panel.show();
    vi.advanceTimersByTime(0);
    return { scope, panel, model };
}

const entry = (message, html = false) => ({ message, html, json: false, timestamp: new Date(), type: "base" });

describe("runtime log panel", () => {
    it("copies safe log text and delegates the Issue report to the runtime action", () => {
        const copy = vi.fn(), copyIssueReport = vi.fn();
        const { scope, panel } = fixture([
            entry('<strong>Runtime warning</strong> https://name:fixture-password@example.test/users/private-id?token=fixture-token', true),
            entry("Cookie: UID=fixture-cookie"),
        ], { copy, copyIssueReport });
        const button = label => [...panel.container.querySelectorAll("button")].find(node => node.textContent === label);
        button("复制全部日志").click();
        const value = copy.mock.calls[0][0];
        expect(value).toContain("Runtime warning");
        expect(value).not.toMatch(/fixture-|private-id|<strong>/);
        const reportButton = button("复制诊断报告");
        reportButton.click();
        expect(copyIssueReport).toHaveBeenCalledOnce();
        scope.dispose();
        reportButton.click();
        expect(copyIssueReport).toHaveBeenCalledOnce();
    });

    it("keeps existing links and linkifies only URL text", () => {
        const { scope, panel } = fixture([
            entry('<a href="//existing.example/a" rel="nofollow">https://caption.example</a> <b title="https://attribute.example">www.plain.example</b>', true),
            entry("转到 //other.example/b"),
        ]);
        const links = [...panel.content.querySelectorAll("a")];
        expect(links.map(link => link.href)).toEqual(["https://existing.example/a", "https://www.plain.example/", "https://other.example/b"]);
        expect(links.every(link => link.relList.contains("noopener") && link.relList.contains("noreferrer"))).toBe(true);
        expect(links[0].textContent).toBe("https://caption.example");
        expect(links[0].relList.contains("nofollow")).toBe(true);
        expect(panel.content.querySelector("b")).toBeNull();
        scope.dispose();
    });

    it("coalesces search updates and clears pending work on disposal", () => {
        const { scope, panel } = fixture([entry("alpha"), entry("bravo")]);
        const replace = vi.spyOn(panel.content, "replaceChildren"), search = panel.container.querySelector("input");
        for (const value of ["b", "br", "bravo"]) {
            search.value = value;
            search.dispatchEvent(new Event("input", { bubbles: true }));
        }
        vi.advanceTimersByTime(119);
        expect(replace).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(replace).toHaveBeenCalledOnce();
        expect(panel.content.textContent).toContain("bravo");
        search.dispatchEvent(new Event("input", { bubbles: true }));
        scope.dispose();
        vi.runAllTimers();
        expect(replace).toHaveBeenCalledOnce();
    });

    it("stacks its dialog and restores the panel on ordinary close or owner disposal", () => {
        const { scope, panel } = fixture();
        const parent = document.createElement("div");
        parent.className = "layui-layer";
        parent.style.zIndex = String(JHS_Z_INDEX.layer + 20);
        document.body.append(parent);
        let root, options;
        const layer = {
            open: vi.fn(value => {
                options = value;
                root = document.createElement("div");
                root.className = "layui-layer";
                root.innerHTML = value.content;
                document.body.append(root);
                value.success(root, 7);
                return 7;
            }),
            close: vi.fn(() => { root.remove(); options.end(); }),
        };
        panel.toggleMaximize();
        const settings = { getDialogArea: () => ["540px", "540px"] };
        panel.openDialog(layer, settings);
        expect(options.zIndex).toBeGreaterThan(Number(parent.style.zIndex));
        expect(root.contains(panel.content)).toBe(true);
        layer.close(7);
        expect(panel.container.contains(panel.content)).toBe(true);
        expect(panel.content.closest(".console-logger-window").classList.contains("maximized")).toBe(true);
        expect(panel.toggle.getAttribute("aria-expanded")).toBe("true");
        panel.openDialog(layer, settings);
        scope.dispose();
        expect(layer.close).toHaveBeenCalledTimes(2);
        expect(root.isConnected).toBe(false);
        expect(panel.container.isConnected).toBe(false);
    });
});

it("rebuilds only safe anchors, dropping executable markup", () => {
    const { panel, scope } = fixture([entry('<img src=x onerror=bad()><a href="javascript:bad()">unsafe</a><a href="https://example.org" onclick="bad()">a<b>b</b></a>', true)]);
    expect(panel.content.querySelectorAll("a")).toHaveLength(1);
    expect(panel.content.querySelector("a").textContent).toBe("ab");
    expect(panel.content.querySelector("img,[onclick]")).toBeNull();
    expect(panel.content.textContent).toContain("unsafe");
    scope.dispose();
});
