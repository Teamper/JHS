// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createSourceFallbackBanner, formatDetailProviderLabel } from "../src/ui/detail/primitives.js";
import { createFc2SourceStatusBadge } from "../src/ui/detail/fc2-workspace-view.js";
import { FC2_WORKSPACE_STYLES } from "../src/ui/detail/fc2-workspace-styles.js";

describe("formatDetailProviderLabel", () => {
    it.each([
        ["javdb", "JavDB"],
        ["javdb-app", "JavDB App"],
        ["javbus", "JavBus"],
        ["fc2ppvdb", "FC2CMADB"],
        ["fc2content", "FC2 市场"],
        ["av123", "123AV"],
        ["dmm", "DMM"],
    ])("maps known provider %s to %s", (providerId, expected) => {
        expect(formatDetailProviderLabel(providerId)).toBe(expected);
    });

    it("falls back to the original string for unknown ids and returns empty string for empty values", () => {
        expect(formatDetailProviderLabel("custom-mirror")).toBe("custom-mirror");
        expect(formatDetailProviderLabel("")).toBe("");
        expect(formatDetailProviderLabel("   ")).toBe("");
        expect(formatDetailProviderLabel(null)).toBe("");
        expect(formatDetailProviderLabel(undefined)).toBe("");
    });
});

describe("createSourceFallbackBanner", () => {
    it("renders source label and refined fallback reason copy without retry button when omitted", () => {
        const banner = createSourceFallbackBanner({
            doc: document,
            sourceId: "fc2ppvdb",
            reason: "VIP_REQUIRED",
        });

        expect(banner.classList.contains("jhs-source-fallback-banner")).toBe(true);
        const pill = banner.querySelector(".jhs-pill.jhs-pill--info");
        expect(pill?.textContent).toBe("当前来源：FC2CMADB（JavDB 需会员权限，已自动回退）");
        expect(banner.querySelector("button")).toBeNull();
    });

    it("renders retry button and invokes onRetry on click", () => {
        const onRetry = vi.fn();
        const banner = createSourceFallbackBanner({
            doc: document,
            sourceId: "fc2content",
            reason: "CF_BLOCKED",
            onRetry,
        });

        expect(banner.querySelector(".jhs-pill--info")?.textContent).toBe(
            "当前来源：FC2 市场（JavDB 触发验证，已自动回退）",
        );
        const button = banner.querySelector("button.jhs-pill.jhs-pill--action");
        expect(button).not.toBeNull();
        expect(button?.getAttribute("type")).toBe("button");
        expect(button?.textContent).toBe("重试 JavDB");

        button?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("supports custom retryLabel and default fallback reason", () => {
        const onRetry = vi.fn();
        const banner = createSourceFallbackBanner({
            doc: document,
            sourceId: "av123",
            reason: "NETWORK_ERROR",
            onRetry,
            retryLabel: "重新连接",
        });

        expect(banner.querySelector(".jhs-pill--info")?.textContent).toBe(
            "当前来源：123AV（JavDB 暂不可用，已自动回退）",
        );
        expect(banner.querySelector("button")?.textContent).toBe("重新连接");
    });

    it("renders malicious sourceId strictly as text without injecting child elements", () => {
        const payload = "<img onerror=alert(1)>";
        const banner = createSourceFallbackBanner({
            doc: document,
            sourceId: payload,
            reason: "OTHER",
        });

        const pill = banner.querySelector(".jhs-pill--info");
        expect(pill).not.toBeNull();
        expect(pill?.children.length).toBe(0);
        expect(pill?.querySelector("img")).toBeNull();
        expect(pill?.textContent).toContain(payload);
    });
});

describe("createFc2SourceStatusBadge", () => {
    it("returns null for primary javdb source or missing detailSource", () => {
        expect(createFc2SourceStatusBadge(null)).toBeNull();
        expect(createFc2SourceStatusBadge(undefined)).toBeNull();
        expect(createFc2SourceStatusBadge({})).toBeNull();
        expect(createFc2SourceStatusBadge({ detailSource: "" })).toBeNull();
        expect(createFc2SourceStatusBadge({ detailSource: "javdb" })).toBeNull();
        expect(createFc2SourceStatusBadge({ detailSource: "javdb", detailFallbackReason: "VIP_REQUIRED" })).toBeNull();
    });

    it.each([
        ["fc2ppvdb", "FC2CMADB", "VIP_REQUIRED", "JavDB 需会员权限，已自动回退"],
        ["fc2content", "FC2 市场", "CF_BLOCKED", "JavDB 触发验证，已自动回退"],
        ["av123", "123AV", "TIMEOUT", "JavDB 暂不可用，已自动回退"],
        ["javbus", "JavBus", undefined, "JavDB 暂不可用，已自动回退"],
    ])("renders %s badge with %s reason and wires retry button", (detailSource, label, detailFallbackReason, reasonCopy) => {
        const onRetry = vi.fn();
        const badge = createFc2SourceStatusBadge({ detailSource, detailFallbackReason }, onRetry);

        expect(badge).not.toBeNull();
        expect(badge?.classList.contains("jhs-source-fallback-banner")).toBe(true);
        expect(badge?.classList.contains("jhs-fc2-source-banner")).toBe(true);
        expect(badge?.querySelector(".jhs-pill.jhs-pill--info")?.textContent).toBe(
            `当前来源：${label}（${reasonCopy}）`,
        );

        const retryBtn = badge?.querySelector("button.jhs-pill.jhs-pill--action");
        expect(retryBtn?.textContent).toBe("重试 JavDB");
        retryBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("renders malicious detailSource as plain text with zero injected child elements", () => {
        const payload = "<img onerror=alert(1)>";
        const badge = createFc2SourceStatusBadge({ detailSource: payload });

        expect(badge).not.toBeNull();
        const pill = badge?.querySelector(".jhs-pill--info");
        expect(pill?.children.length).toBe(0);
        expect(badge?.querySelector("img")).toBeNull();
        expect(pill?.textContent).toBe(`当前来源：${payload}（JavDB 暂不可用，已自动回退）`);
    });
});

describe("FC2_WORKSPACE_STYLES source banner rules", () => {
    it("defines restrained token-based layout and touch-target styles", () => {
        expect(FC2_WORKSPACE_STYLES).toContain(".jhs-fc2-source-banner, .jhs-source-fallback-banner");
        expect(FC2_WORKSPACE_STYLES).toContain("gap:var(--jhs-space-2)");
        expect(FC2_WORKSPACE_STYLES).toContain("margin:0 0 var(--jhs-space-3)");
        expect(FC2_WORKSPACE_STYLES).toContain(".jhs-fc2-source-banner .jhs-pill--action, .jhs-source-fallback-banner .jhs-pill--action { min-height:var(--jhs-touch-target); }");
    });
});
