// @ts-check

const MIN_YEAR = 1900;

/** Zero denotes an open endpoint in the selectors. @param {URL} url @param {number} latest */
function readRange(url, latest) {
    const value = url.searchParams.get("jhs_year");
    if (value === "all") return { first: 0, last: 0 };
    const match = /^(all|[1-9]\d{3})-(all|[1-9]\d{3})$/.exec(value ?? "");
    if (!match) return null;
    const first = Number(match[1]) || 0, last = Number(match[2]) || 0;
    const start = first || MIN_YEAR, end = last || latest;
    return start >= MIN_YEAR && start <= end && end <= latest ? { first, last } : null;
}

/** @param {URL} url @param {number} latest @param {number} [first] @param {number} [last] */
function applyYears(url, latest, first, last) {
    url.searchParams.delete("page");
    url.searchParams.delete("jhs_year");
    url.searchParams.delete("c11");
    if (first !== undefined && last !== undefined) {
        if (last && first > last) [first, last] = [last, first];
        url.searchParams.set("c11", String(last || latest));
        if (!first && !last) url.searchParams.set("jhs_year", "all");
        else if (first !== last) url.searchParams.set("jhs_year", `${first || "all"}-${last || "all"}`);
    }
    return url.href;
}

/** @param {Window} win @param {import("../../core/lifecycle-scope.js").LifecycleScope} scope */
export function mountTagYears(win, scope) {
    const url = new URL(win.location.href);
    if (!/^\/tags\/?$/.test(url.pathname)) return null;
    const doc = win.document;
    // JavDB already returns next year's releases before adding that year to #tags.
    const latest = new Date().getFullYear() + 1;
    const range = readRange(url, latest);
    const year = Number(url.searchParams.get("c11"));
    if (range && (!Number.isInteger(year) || year < (range.first || MIN_YEAR) || year > (range.last || latest))) {
        win.location.replace(applyYears(url, latest, range.first, range.last));
        return null;
    }
    const years = new Set([latest]);
    const native = doc.querySelectorAll('select[name="c11"] option, :is(#tags, .tag-filters, .tags-filter) a[href*="c11="], [data-key="c11"] [data-value]');
    for (const node of native) {
        const value = node.getAttribute("value") ?? node.getAttribute("data-value") ??
            node.getAttribute("href")?.match(/[?&]c11=(\d{4})(?:&|$)/)?.[1] ?? node.textContent.trim();
        if (/^\d{4}$/.test(value) && Number(value) >= MIN_YEAR && Number(value) <= latest) years.add(Number(value));
    }
    if (years.size < 2) {
        for (let y = latest - 1; y >= 1970; y--) years.add(y);
    }
    if (Number.isInteger(year) && year >= MIN_YEAR && year <= latest) years.add(year);
    if (range?.first) years.add(range.first);
    if (range?.last) years.add(range.last);
    const options = [...years].sort((a, b) => b - a);
    const row = doc.createElement("div");
    row.className = "jhs-tag-years";
    const select = (/** @type {string} */ label, /** @type {number} */ selected) => {
        const input = doc.createElement("select");
        input.setAttribute("aria-label", label);
        for (const y of [0, ...options]) {
            const option = doc.createElement("option");
            option.value = String(y);
            option.textContent = y ? String(y) : "全部";
            option.selected = y === selected;
            input.append(option);
        }
        return input;
    };
    const from = select("起始年份", range?.first ?? year);
    const to = select("结束年份", range?.last ?? year);
    const button = (/** @type {string} */ label, /** @type {() => void} */ action) => {
        const el = doc.createElement("button");
        el.type = "button";
        el.className = "jhs-btn jhs-btn--secondary";
        el.textContent = label;
        scope.listen(el, "click", action);
        return el;
    };
    row.append("年份", from, "至", to,
        button("应用", () => win.location.assign(applyYears(new URL(win.location.href), latest, Number(from.value), Number(to.value)))),
        button("清除", () => win.location.assign(applyYears(new URL(win.location.href), latest))));
    const anchor = doc.querySelector('#tags, .tag-filters, .tags-filter, form[action="/tags"]') ?? doc.querySelector(".main-tabs");
    if (anchor) anchor.after(row);
    else doc.querySelector(".movie-list")?.before(row);
    scope.addCleanup(() => row.remove());
    if (!range) return null;

    const status = doc.createElement("span");
    status.setAttribute("role", "status");
    row.append(status);
    const capped = new Set();
    return {
        openStart: !range.first,
        /** @param {string} current @param {string | null} href */
        next(current, href) {
            const target = new URL(current);
            const params = target.searchParams;
            const currentYear = Number(params.get("c11"));
            const page = Number(params.get("page") ?? 1);
            const link = href && URL.canParse(href, current) ? new URL(href, current) : null;
            const nextPage = Number(link?.searchParams.get("page"));
            if (link && link.origin === target.origin && link.pathname === target.pathname && Number.isSafeInteger(nextPage) && nextPage > page) {
                params.set("page", String(nextPage));
            } else {
                if (page >= 60 && !href) capped.add(currentYear);
                if (currentYear <= (range.first || MIN_YEAR)) return null;
                params.set("c11", String(currentYear - 1));
                params.delete("page");
            }
            return target.href;
        },
        /** @param {string} current */
        show(current) {
            const visible = Number(new URL(current).searchParams.get("c11"));
            const warning = capped.size ? [...capped].join("、") + " 年可能有截断" : "";
            status.textContent = capped.has(visible) && capped.size === 1 ? warning :
                [visible + " 年", warning].filter(Boolean).join(" · ");
        },
    };
}
