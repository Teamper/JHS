import { expect, test } from "@playwright/test";
import { injectRealLayer } from "../harness/real-layer.js";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";

async function boot(page, context) {
    await fulfillHostFixtures(context);
    await page.goto("https://javdb.com/");
    await injectUserscriptRuntime(page, {
        hostStyles: true,
        realFeedback: true,
        beforeUserscriptInjection: injectRealLayer,
        settingOverrides: { themeMode: "dark", enableLoadReview: "no" },
    });
}

test("nested details and logs stack below feedback overlays", async ({ page, context }, info) => {
    test.skip(info.project.name !== "desktop-wide", "one browser surface owns the nested Layer fixture");
    await boot(page, context);
    await page.evaluate(() => {
        for (let index = 0; index < 5; index++) window.layer.open({ type: 1, title: `父层 ${index}`, content: "内容", anim: -1 });
        window.unsafeWindow.utils.openPage("/v/test-id", "层级详情");
        window.unsafeWindow.clog.openDialog();
        window.unsafeWindow.loading();
        window.unsafeWindow.show.info("层级提示", { duration: -1 });
    });
    await expect(page.locator(".layui-layer-title").last()).toHaveText("JHS 运行日志");
    const levels = await page.evaluate(() => {
        const read = name => Number(getComputedStyle(document.documentElement).getPropertyValue(name));
        const layers = [...document.querySelectorAll(".layui-layer")].map(node => Number(getComputedStyle(node).zIndex));
        return {
            layers, viewer: read("--jhs-z-viewer"),
            loading: Number(getComputedStyle(document.querySelector(".loading-container")).zIndex),
            toast: Number(getComputedStyle(document.querySelector(".jhs-toast")).zIndex),
            tooltip: read("--jhs-z-tooltip"),
        };
    });
    expect(levels.layers).toHaveLength(7);
    for (let index = 1; index < levels.layers.length; index++) expect(levels.layers[index]).toBeGreaterThan(levels.layers[index - 1]);
    expect(levels.layers.at(-1)).toBeLessThan(levels.viewer);
    expect(levels.viewer).toBeLessThan(levels.loading);
    expect(levels.loading).toBeLessThan(levels.toast);
    expect(levels.toast).toBeLessThan(levels.tooltip);
});

test("compact Escape and scroll locks stay with the current overlay", async ({ page, context }, info) => {
    test.skip(info.project.name !== "mobile", "one compact surface owns the overlay interaction fixture");
    await boot(page, context);
    const fab = page.locator("#jhs-fab"), menu = page.locator("#jhs-fab-menu");
    const lock = () => page.evaluate(() => document.body.style.overflow);
    const original = await lock();
    await fab.click();
    expect(await lock()).toBe("hidden");
    await expect(menu.getByRole("menuitemcheckbox", { name: "隐私遮罩" })).toHaveAttribute("aria-checked", "false");
    await menu.locator('[data-action="quickFilter"]').click();
    await fab.focus();
    await page.keyboard.press("Escape");
    await expect(menu.locator('[data-action="quickFilter"]')).toBeFocused();
    await expect(fab).toHaveAttribute("aria-expanded", "true");
    await fab.focus();
    await page.keyboard.press("Escape");
    await expect(fab).toHaveAttribute("aria-expanded", "false");
    expect(await lock()).toBe(original);
    await fab.click();
    await menu.getByRole("menuitem", { name: "设置", exact: true }).click();
    const sheet = page.locator("#jhs-quick-setting-sheet");
    await expect(sheet).toBeVisible();
    await page.evaluate(() => window.layer.open({
        type: 1, title: "上层弹窗", content: "<button>首项</button><button>末项</button>", scrollbar: false, anim: -1,
    }));
    const dialog = page.getByRole("dialog", { name: "上层弹窗" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "末项" }).focus();
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate(root => root.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(sheet).toBeVisible();
    expect(await lock()).toBe("hidden");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    expect(await lock()).toBe(original);
});

test("settings size compact buttons for desktop and touch widths", async ({ page, context }, info) => {
    test.skip(!["desktop-wide", "mobile", "mobile-landscape"].includes(info.project.name), "cover desktop, portrait and short landscape settings");
    await boot(page, context);
    await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog());
    await expect(page.locator("#saveBtn")).toHaveAttribute("data-jhs-settings-ready", "true");
    const geometry = await page.locator(".jhs-setting-layout").evaluate(async root => {
        await Promise.allSettled(root.closest(".layui-layer").getAnimations().map(animation => animation.finished));
        const probe = document.createElement("section");
        probe.innerHTML = '<div class="jhs-setting-row jhs-setting-row--action"><span>标签</span><button type="button" class="jhs-btn jhs-btn--sm" disabled aria-busy="true">操作</button></div><textarea></textarea><button type="button" class="keyword-remove jhs-btn" disabled>×</button><input type="range" disabled>';
        root.querySelector(".jhs-setting-main").append(probe);
        const style = selector => getComputedStyle(probe.querySelector(selector));
        const button = selector => {
            const node = probe.querySelector(selector), computed = getComputedStyle(node);
            const { height, width } = node.getBoundingClientRect();
            return { minHeight: parseFloat(computed.minHeight), minWidth: parseFloat(computed.minWidth), height, width, cursor: computed.cursor };
        };
        const token = name => parseFloat(getComputedStyle(root).getPropertyValue(name));
        return {
            tracks: style(".jhs-setting-row").gridTemplateColumns.trim().split(/\s+/).length,
            textSize: parseFloat(style("textarea").fontSize),
            compactButton: button(".jhs-btn--sm"),
            keywordButton: button(".keyword-remove"),
            touch: token("--jhs-touch-target"),
            small: token("--jhs-control-height-sm"),
            icon: token("--jhs-icon-sm"),
            sliderBackground: style('input[type="range"]').backgroundColor,
        };
    });
    expect(geometry.compactButton.cursor).toBe("progress");
    expect(geometry.keywordButton.cursor).toBe("not-allowed");
    expect(geometry.sliderBackground).toBe("rgba(0, 0, 0, 0)");
    if (info.project.name === "desktop-wide") {
        expect(geometry.tracks).toBe(2);
        expect(geometry.compactButton.minHeight).toBe(geometry.small);
        expect(geometry.keywordButton.minHeight).toBe(geometry.icon);
        expect(geometry.compactButton.height).toBeLessThan(geometry.touch);
        expect(geometry.keywordButton.height).toBeLessThan(geometry.touch);
        return;
    }
    expect(geometry.tracks).toBe(1);
    expect(geometry.textSize).toBeGreaterThanOrEqual(16);
    expect(geometry.touch).toBe(44);
    expect(geometry.compactButton.minHeight).toBe(geometry.touch);
    expect(geometry.keywordButton.minHeight).toBe(geometry.touch);
    expect(geometry.compactButton.height).toBeGreaterThanOrEqual(geometry.touch);
    expect(geometry.keywordButton.height).toBeGreaterThanOrEqual(geometry.touch);
    expect(geometry.keywordButton.minWidth).toBe(geometry.touch);
    expect(geometry.keywordButton.width).toBeGreaterThanOrEqual(geometry.touch);
});

test("the log disclosure keeps the accent through hover and expansion", async ({page,context}, info) => {
    test.skip(info.project.name !== "desktop-wide", "standard desktop pointer");
    await fulfillHostFixtures(context);
    await page.goto("https://javdb.com/");
    await injectUserscriptRuntime(page, { hostStyles: true, realFeedback: true, settingOverrides: { themeMode: "light" } });
    await page.evaluate(() => window.unsafeWindow.clog.show());
    const toggle = page.locator(".console-logger-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const accent = await toggle.evaluate(node => {
        const probe = document.createElement("span");
        probe.style.color = "var(--jhs-accent-text-on)";
        probe.style.backgroundColor = "var(--jhs-accent)";
        node.append(probe);
        const result = { color: getComputedStyle(probe).color, background: getComputedStyle(probe).backgroundColor };
        probe.remove();
        return result;
    });
    await toggle.hover();
    await expect(toggle).toHaveCSS("color", accent.color);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await toggle.getAttribute("aria-pressed")).toBeNull();
    await page.mouse.move(0, 0);
    await expect(toggle).toHaveCSS("background-color", accent.background);
    await expect(page.locator(".console-logger-maximize-toggle")).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".console-logger-filter[aria-pressed=true]")).toHaveCount(1);
});

test("a keyboard confirmation is centered and shields the parent layer", async ({ page, context }, info) => {
    test.skip(info.project.name !== "desktop-wide", "standard desktop keyboard position");
    await boot(page, context);
    await page.evaluate(() => {
        window.layer.open({ type: 1, title: "上级工作区", content: "<div>上级内容</div>", area: ["540px", "420px"], shadeClose: true, anim: -1 });
        window.utils.q(null, "键盘确认测试", () => {});
    });
    const parent = page.locator(".layui-layer").filter({ hasText: "上级内容" });
    const confirmation = page.locator(".layui-layer-dialog").filter({ hasText: "键盘确认测试" });
    const origin = () => confirmation.evaluate(node => ({ left: node.style.left, top: node.style.top }));
    await expect(confirmation).toBeVisible();
    const defaultPosition = await origin();
    await page.keyboard.press("Escape");
    await expect(confirmation).toHaveCount(0);
    await page.evaluate(() => window.utils.q({ clientX: 0, clientY: 0 }, "键盘确认测试", () => {}));
    await expect(confirmation).toBeVisible();
    expect(await origin()).toEqual(defaultPosition);
    const id = (await confirmation.getAttribute("id")).replace("layui-layer", "");
    await expect(page.locator("#layui-layer-shade" + id)).toBeVisible();
    await page.mouse.click(4, 4);
    await expect(parent).toBeVisible();
    await expect(confirmation).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirmation).toHaveCount(0);
    await expect(parent).toBeVisible();
});
