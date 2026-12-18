// @ts-check
import { cleanActressName, readCleanActorElementText } from "./actress-measurements.js";
import { resolveJavDbMovieIdentity } from "./movie-identity.js";
import { JhsError } from "./jhs-error.js";

const JAVDB_NON_NAME_META_RE = /^(?:女[優优]|男[優优]|有[碼码]|無[碼码]|无[码碼]|歐美|欧美|素[人]|FC2|VR|動畫|动画|中文字幕)$/iu;
const JAVDB_ACTOR_PATH = /^\/actors\/([^/?#]+)/u;
const JAVDB_NUMERIC_META_RE = /^(?:\d+(?:\.\d+)?(?:\s*(?:cm|kg|歳|岁|年|月|日|部))?|(?:19|20)\d{2}[-/.年].*|\d+\s*[-/]\s*\d+(?:\s*[-/]\s*\d+)+|(?:[BWH]\s*\d+|身高|体重|體重|三围|三圍|胸围|胸圍|腰围|腰圍|臀围|臀圍|罩杯|年齢|年齡|出生|生日|血型).*|[A-Z](?:カップ|罩杯|cup))$/iu;

/** @param {string} token */
function isJavDbNonNameMetaToken(token) {
    if (!token || token.includes("影片")) return true;
    if (JAVDB_NON_NAME_META_RE.test(token) || JAVDB_NUMERIC_META_RE.test(token)) return true;
    return /\b[BWH]\d{2,3}\b|^\d+\s*(?:cm|kg|歳|岁)\b/iu.test(token);
}

/** @typedef {{name: string, starId: string | null, role: "actress" | "actor" | "unknown", url: string | null, link: Element | null}} MovieActor */

/** Resolve actor identities only from a canonical, same-host actor detail link. @param {Element | null} link @param {string} baseUrl */
function readActorIdentity(link, baseUrl) {
    try {
        const href = link?.getAttribute("href");
        if (!href) return null;
        const base = new URL(baseUrl), url = new URL(href, base);
        const match = url.pathname.match(/^\/actors\/([\w-]+)\/?$/u);
        if (!match || !["http:", "https:"].includes(url.protocol) || url.origin !== base.origin) return null;
        return { starId: match[1], url: `${url.origin}/actors/${match[1]}` };
    } catch { return null; }
}

/** Read transient cast DOM references without inferring a role from an unmarked actor link.
 * @param {Document | Element} root @param {string} baseUrl
 * @returns {{actors: MovieActor[], panel: Element | null}}
 */
export function parseJavDbMovieActors(root, baseUrl) {
    const heading = [...root.querySelectorAll("strong, .label")].find((element) => /^(?:演员|演員)\s*[:：]?$/u.test(element.textContent?.trim() || ""));
    const firstMarker = root.querySelector(".actor-female, .actor-male, .female, .male");
    const panel = heading?.closest(".panel-block") ?? heading?.parentElement ?? firstMarker?.closest(".panel-block") ?? null;
    const castRoot = panel?.querySelector("a[href], .female, .male") ? panel : root;
    /** @type {MovieActor[]} */ const actors = [];
    const seen = new Set();
    for (const element of castRoot.querySelectorAll("a[href], .female, .male")) {
        let source = element;
        /** @type {MovieActor["role"]} */ let role = "unknown";
        if (element.matches(".female, .male")) {
            role = element.matches(".female") ? "actress" : "actor";
            let previous = element.previousSibling;
            while (previous && !previous.textContent?.trim()) previous = previous.previousSibling;
            if (!previous) continue;
            if (previous.nodeType !== 1) {
                const name = previous.textContent?.trim() || "", key = `${role}:name:${name}`;
                if (name && !seen.has(key)) { seen.add(key); actors.push({ name, role, starId: null, url: null, link: null }); }
                continue;
            }
            source = /** @type {Element} */ (previous);
        } else {
            const marker = element.nextElementSibling;
            if (element.matches(".actor-female") || marker?.matches(".female")) role = "actress";
            else if (element.matches(".actor-male") || marker?.matches(".male")) role = "actor";
        }
        const link = source.matches("a[href]") ? source : null;
        const identity = readActorIdentity(link, baseUrl), name = source.textContent?.trim() || "";
        if (!name || role === "unknown" && !identity) continue;
        const key = `${role}:${identity ? `id:${identity.starId}` : `name:${name}`}`;
        if (seen.has(key)) continue;
        seen.add(key);
        actors.push({ name, role, starId: identity?.starId ?? null, url: identity?.url ?? null, link });
    }
    return { actors, panel };
}

/** @param {Document} doc @param {string} baseUrl */
export function readJavDbMovieRef(doc, baseUrl) {
    const location = new URL(baseUrl);
    const copiedCarNum = doc.querySelector('.column-video-info a[data-clipboard-text][title*="番"], .video-detail a[data-clipboard-text][title*="番"], .column-video-info a[data-clipboard-text][data-jhs-privacy-original-title*="番"], .video-detail a[data-clipboard-text][data-jhs-privacy-original-title*="番"]')?.getAttribute("data-clipboard-text");
    const copiedTitleCarNum = doc.querySelector('a[title="複製番號"],a[data-jhs-privacy-original-title="複製番號"]')?.getAttribute("data-clipboard-text");
    const panelNumbers = [];
    for (const panel of doc.querySelectorAll(".column-video-info .panel-block, .video-detail .panel-block, .movie-panel-info .panel-block")) {
        const label = panel.querySelector("strong, .label")?.textContent?.trim() ?? "";
        if (!/(?:番号|番號|^ID)\s*[:：]?/i.test(label)) continue;
        panelNumbers.push(panel.querySelector("[data-clipboard-text]")?.getAttribute("data-clipboard-text") || panel.querySelector(".value")?.textContent);
    }
    const fallbackCarNum = [...doc.querySelectorAll("#video_id, .video-id, .video-title strong")]
        .find(element => !element.closest(".movie-list, .masonry, .item"))?.textContent;
    const identity = resolveJavDbMovieIdentity([copiedCarNum, copiedTitleCarNum, ...panelNumbers, fallbackCarNum], location.href,
        { hint: location.searchParams.get("jhsCarNum") });
    return identity.carNum ? Object.freeze({ ...identity, url: location.href, site: "javdb" }) : null;
}

/** @param {Document | Element} root @param {string} baseUrl */
export function readJavDbActorProfile(root, baseUrl) {
    let starId = null;
    let isUncensored = false;
    try {
        const parsed = new URL(baseUrl, "https://javdb.com");
        if (parsed.pathname.includes("uncensored")) isUncensored = true;
        const match = parsed.pathname.match(JAVDB_ACTOR_PATH);
        if (match) {
            try { starId = decodeURIComponent(match[1]); }
            catch { starId = match[1]; }
        }
    } catch {
        starId = null;
    }
    const title = root.querySelector(".actor-section-name");
    const anchorParent = title?.parentElement ?? null;
    /** @type {string[]} */
    const names = [];
    const seen = new Set();
    const pushName = (/** @type {string} */ raw) => {
        const cleaned = cleanActressName(raw);
        if (!cleaned || seen.has(cleaned)) return;
        seen.add(cleaned);
        names.push(cleaned);
    };
    if (title) {
        const titleText = readCleanActorElementText(title);
        if (/無碼|无码/u.test(titleText)) isUncensored = true;
        for (const part of titleText.split(/[,，、]/u)) pushName(part);
    }
    for (const meta of root.querySelectorAll(".section-meta")) {
        const text = readCleanActorElementText(meta);
        if (!text || text.includes("影片")) continue;
        if (/無碼|无码/u.test(text)) isUncensored = true;
        for (const part of text.split(/[,，、]/u)) {
            const cleaned = cleanActressName(part);
            if (!cleaned || isJavDbNonNameMetaToken(cleaned)) continue;
            if (!seen.has(cleaned)) {
                seen.add(cleaned);
                names.push(cleaned);
            }
        }
    }
    if (!names.length) return null;
    return Object.freeze({ starId: starId || null, name: names[0], names: Object.freeze(names), actressType: isUncensored ? "uncensored" : "censored", anchorParent });
}

/** @param {Document} doc @param {string} baseUrl */
export function readJavDbMovieInfo(doc, baseUrl) {
    const ref = readJavDbMovieRef(doc, baseUrl);
    if (!ref) return null;
    const { actors } = parseJavDbMovieActors(doc, baseUrl);
    const dateLabel = [...doc.querySelectorAll("strong")].find((element) => element.textContent?.includes("日期:"));
    const publishTime = dateLabel?.parentElement?.querySelector(".value")?.textContent?.trim() ?? "";
    const title = doc.querySelector(".column-video-info h1, .video-detail h1, .video-title, h2.title")?.textContent?.trim() ?? "";
    return Object.freeze({ ...ref, title, actress: actors.filter(actor => actor.role === "actress").map(actor => actor.name).join(" "), actors: actors.filter(actor => actor.role === "actor").map(actor => actor.name).join(" "), publishTime });
}

/** @param {Document | Element} sourceRoot @param {{ownedListRoots?: WeakSet<Element>}} [options] */
export function resolveJavDbListBoundary(sourceRoot, options = {}) {
    const listRoots = [...sourceRoot.querySelectorAll(".movie-list")].filter(root => !root.closest('.layui-layer,[data-jhs-native-gallery]'));
    const candidates = listRoots.filter(root => !root.closest('[data-jhs-native-recommendations]'));
    if (sourceRoot.nodeType === 1 && /** @type {Element} */ (sourceRoot).matches(".movie-list")) candidates.unshift(/** @type {Element} */ (sourceRoot));
    const owned = candidates.filter(root => options.ownedListRoots?.has(root));
    const after = (/** @type {Element} */ anchor) => {
        for (let node = anchor.nextElementSibling; node; node = node.nextElementSibling) if (candidates.includes(node)) return node;
        return null;
    };
    const anchored = candidates.length === 1 ? [] : [...sourceRoot.querySelectorAll(".toolbar,.main-tabs-wrap,.main-tabs")]
        .filter(anchor => !anchor.closest('.movie-list,.layui-layer') && !anchor.parentElement?.closest('.main-tabs-wrap'))
        .map(after).filter(Boolean);
    const paged = candidates.length === 1 ? [] : [...sourceRoot.querySelectorAll(".pagination,.pagination-list")].map(pagination => {
        for (let node = pagination.previousElementSibling; node; node = node.previousElementSibling) if (candidates.includes(node)) return node;
        return null;
    }).filter(Boolean);
    const unique = (/** @type {Array<Element | null>} */ roots) => [...new Set(roots)];
    const choices = unique(owned.length ? owned : anchored.length ? anchored : paged.length ? paged : candidates);
    const root = choices.length === 1 ? choices[0] : null;
    if (!root) return null;
    const container = root.parentElement;
    const otherLists = listRoots.filter(list => list !== root);
    const containsOtherList = (/** @type {Element} */ element) => otherLists.some(list => element.contains(list));
    let pagination = null, nextLink = null;
    let sibling = root.nextElementSibling;
    for (; sibling && !containsOtherList(sibling); sibling = sibling.nextElementSibling) {
        if (sibling.matches(".pagination,.pagination-list")) pagination = sibling;
        nextLink ||= sibling.matches(".pagination-next") ? sibling : sibling.querySelector(".pagination-next");
        if (pagination) break;
    }
    // Older host layouts place the only pagination outside the list container.
    if (!otherLists.length) {
        const regions = [...sourceRoot.querySelectorAll(".pagination")];
        const standalone = [...sourceRoot.querySelectorAll(".pagination-list")];
        pagination ||= regions.length === 1 ? regions[0] : !regions.length && standalone.length === 1 ? standalone[0] : null;
        const links = [...sourceRoot.querySelectorAll(".pagination-next")];
        nextLink ||= links.length === 1 ? links[0] : null;
    } else if (!sibling && !pagination && !nextLink) {
        const regions = [];
        for (let node = container?.nextElementSibling; node && sourceRoot.contains(node) && !containsOtherList(node); node = node.nextElementSibling) {
            if (node.matches(".pagination,.pagination-list")) regions.push(node);
        }
        if (regions.length === 1) {
            pagination = regions[0];
            nextLink = pagination.querySelector(".pagination-next");
        }
    }
    return { root, container, pagination, nextLink };
}

/** @param {Document} doc */
export function locateJavDbDetailRoot(doc) { return doc.querySelector(".video-detail") ?? doc.querySelector(".movie-panel-info")?.closest(".container") ?? doc.querySelector("main"); }

/** @param {Document} doc @param {string} baseUrl */
export function getJavDbDetailImageSequence(doc, baseUrl) {
    return getJavDbDetailGalleryBoundaries(doc).flatMap(boundary => boundary.items).flatMap(trigger => {
        if (trigger.closest(".screen-container")) return [];
        const image = trigger.querySelector("img");
        if (!image || trigger.matches(".preview-video-container") || trigger.getAttribute("data-action")?.includes("loadPreview") || trigger.querySelector("video") || trigger.getAttribute("href")?.startsWith("#")) return [];
        const href = trigger.getAttribute("href");
        if (!href) return [];
        let url;
        try { url = new URL(href, baseUrl); } catch { return []; }
        if (url.origin === new URL(baseUrl).origin && /^\/v\//.test(url.pathname)) return [];
        return ["https:","http:"].includes(url.protocol) ? [{ trigger, image, url:url.href }] : [];
    });
}

/** @param {Document} doc */
export function readJavDbDetailPreview(doc) {
    const root = locateJavDbDetailRoot(doc);
    const trigger = root?.querySelector(".preview-video-container");
    const video = root?.querySelector("video#preview-video") ?? doc.querySelector("video#preview-video");
    if (!trigger && !video) return null;
    const image = trigger?.querySelector("img");
    return {
        poster: image?.getAttribute("data-src") || image?.getAttribute("src") || video?.getAttribute("poster") || null,
        video: video?.getAttribute("src") || video?.querySelector("source[src]")?.getAttribute("src") || null,
        endpoint: video?.getAttribute("data-url") || null,
        requiresLogin: Boolean(trigger?.hasAttribute("data-auth-open") || trigger?.querySelector("[data-auth-open]")),
    };
}

/** @param {Document} doc */
export function getJavDbDetailGalleryBoundaries(doc) {
    const root = locateJavDbDetailRoot(doc);
    if (!root) return [];
    return [...root.querySelectorAll(".tile-images,.preview-images")].filter(gallery => !gallery.querySelector(".tile-images,.preview-images") && !isJavDbDetailRecommendationList(gallery)).map(gallery => ({
        root: gallery, region: getJavDbDetailMediaRegion(root, gallery),
        items: [...gallery.querySelectorAll(".tile-item,a,button")].filter(item => item.closest(".screen-container") ? item.matches(".screen-container") : !!item.querySelector("img") && !item.querySelector("a,button,.tile-item")),
    }));
}

/** @param {Document} doc @param {string} pathname */
export function getJavDbDetailRecommendationBoundaries(doc, pathname) {
    const root = locateJavDbDetailRoot(doc);
    if (!root || !(pathname.startsWith("/v/") || pathname.startsWith("/movies/"))) return [];
    return [...doc.querySelectorAll(".movie-list,.tile-images")].filter(list => isJavDbDetailRecommendationList(list) && !list.closest("#magnets-content,[data-jhs-slot],.layui-layer") && !list.hasAttribute("data-jhs-primary-list")).map(list => {
        const panel = list.closest('.message.video-panel') || list.closest('section');
        return { root:list, region:getJavDbDetailMediaRegion(root,list), panel, heading:panel?.querySelector('.message-header') || panel?.querySelector(':scope > h3') };
    });
}

/** @param {Element} list */
export function isJavDbDetailRecommendationList(list) {
    return list.matches(".movie-list,.tile-small") || !!list.querySelector('a.tile-item[href] .video-number');
}

/** @param {Element} root @param {Element} node */
export function getJavDbDetailMediaRegion(root, node) {
    if (!root.contains(node)) return node.parentElement ?? node;
    let region = node;
    while (region.parentElement && region.parentElement !== root) region = region.parentElement;
    return region === node ? root : region;
}

/** @param {Document} doc */
export function locateJavDbNativeMagnets(doc) { return doc.querySelector("#magnets-content"); }

/** @param {string} html @param {string} baseUrl */
export function parseJavDbActorMovies(html, baseUrl) {
    return parseJavDbActorMoviePage(html, baseUrl).items;
}

/** @param {string} html @param {string} baseUrl */
export function parseJavDbActorMoviePage(html, baseUrl) {
    if (typeof html !== "string") throw new TypeError("JavDB actor page must be HTML text");
    const document = new DOMParser().parseFromString(html, "text/html"), challenge = document.querySelector("title")?.textContent ?? document.body?.textContent ?? "";
    if (/Just a moment|cf-chl-|Cloudflare/i.test(challenge)) throw new JhsError("CF_BLOCKED", "JavDB 需要通过 Cloudflare 验证");
    const source = "javdb-web";
    if (!document.querySelector(".movie-list,.empty-message")) {
        if (document.querySelector('form[action="/login"], form[action="/users/sign_in"]')) {
            throw new JhsError("AUTH_REQUIRED", "请先登录 JavDB 网页，再重试", { source });
        }
        if (document.querySelector(".need_vip, #need_vip, [data-need-vip]") || /\bneed_vip\b/i.test(document.body.textContent ?? "")) {
            throw new JhsError("VIP_REQUIRED", "JavDB 要求会员权限才能查看此页面", { source });
        }
        throw new JhsError("PARSE_ERROR", "新作品检测-解析列表失败", { source });
    }
    const items = [...document.querySelectorAll(".movie-list .item")];
    let confirmedEmpty = false;
    if (!items.length) {
        const lists = [...document.querySelectorAll(".movie-list")];
        if (lists.some(list => list.children.length > 0)) {
            throw new JhsError("PARSE_ERROR", "新作品检测-列表结构疑似变化，已中止写入", { source, details: { reason: "schema-drift" } });
        }
        confirmedEmpty = !!document.querySelector(".empty-message, .no-results, .no-result") ||
            lists.some(list => /暂无内容|暫無內容|沒有找到|没有找到|未找到|無結果|无结果|\bno\s+(?:results|movies)\b/iu.test(list.textContent ?? ""));
        if (!confirmedEmpty) {
            throw new JhsError("PARSE_ERROR", "新作品检测-未确认空列表，已中止写入", { source, details: { reason: "unconfirmed-empty" } });
        }
    }
    const href = document.querySelector(".pagination-next[href]:not([disabled], [aria-disabled=true])")?.getAttribute("href");
    const next = href ? new URL(href, baseUrl) : null;
    if (next) {
        const current = new URL(baseUrl);
        if (!items.length || next.origin !== current.origin || next.username || next.password ||
            !/^\/actors\/[\w-]+\/?$/u.test(next.pathname) || next.pathname.replace(/\/$/u, "") !== current.pathname.replace(/\/$/u, "") ||
            Number(next.searchParams.get("page")) <= Number(current.searchParams.get("page") || 1) ||
            !Number.isSafeInteger(Number(next.searchParams.get("page")))) {
            throw new JhsError("PARSE_ERROR", "演员作品下一页地址无效");
        }
        next.searchParams.set("t", "d");
        next.hash = "";
    }
    return Object.freeze({ state: items.length ? "success" : "confirmed-empty", confirmedEmpty, nextUrl: next?.href ?? null, items: Object.freeze(items.map((item) => {
        const titleNode = item.querySelector(".video-title"), rawCarNum = titleNode?.querySelector("strong")?.textContent?.trim() ?? "";
        const numbers = [...item.querySelectorAll(".video-title strong, .video-number")].map(element => element.textContent);
        const rawCover = item.querySelector("img")?.getAttribute("src") ?? "", href = item.querySelector("a[href]")?.getAttribute("href") ?? "";
        const identity = resolveJavDbMovieIdentity(numbers, href, { baseUrl });
        const scoreText = item.querySelector(".score .value, .score")?.textContent?.trim() ?? "", countText = item.querySelector(".score .count, .meta .count")?.textContent?.trim() ?? "";
        return Object.freeze({
            ...identity, title: (titleNode?.textContent ?? "").replace(rawCarNum, "").trim(),
            coverUrl: rawCover ? new URL(rawCover, baseUrl).href.replace("thumbs", "covers") : null,
            url: href ? new URL(href, baseUrl).href : null, publishTime: item.querySelector(".meta")?.textContent?.trim() || null,
            score: Number.parseFloat(scoreText) || 0, voteCount: Number.parseInt(countText.replace(/[^\d]/g, "")) || 0,
        });
    })) });
}

/** @param {string} html @param {string} baseUrl @param {{allowEmptySearch?: boolean}} [options] */
export function parseJavDbActorCollection(html, baseUrl, options = {}) {
    if (typeof html !== "string") throw new TypeError("JavDB actor collection must be HTML text");
    const document = new DOMParser().parseFromString(html, "text/html"), challenge = document.querySelector("title")?.textContent ?? document.body?.textContent ?? "";
    if (/Just a moment|cf-chl-|Cloudflare/i.test(challenge)) return Object.freeze({ state: "challenge", isEmpty: false, actors: Object.freeze([]), nextUrl: null });
    const container = document.querySelector("#actors");
    if (!container) {
        if (options.allowEmptySearch) {
            const bodyText = document.querySelector("main, section, .container")?.textContent ?? "";
            if (document.querySelector(".empty-message") || /沒有找到|没有找到|暫無|暂无|No result/iu.test(bodyText)) {
                return Object.freeze({ state: "valid", isEmpty: true, actors: Object.freeze([]), nextUrl: null });
            }
        }
        return Object.freeze({ state: "invalid", isEmpty: false, actors: Object.freeze([]), nextUrl: null });
    }
    try {
        const boxes = [...container.querySelectorAll(".actor-box")], actors = boxes.map((box) => {
            const anchor = box.querySelector("a[title][href]"), title = anchor?.getAttribute("title") ?? "", href = anchor?.getAttribute("href") ?? "";
            const avatarSrc = anchor?.querySelector("img")?.getAttribute("src") ?? "", allName = title.split(",").map((name) => name.trim()).filter(Boolean), actorUrl = new URL(href, baseUrl), starId = actorUrl.pathname.split("/").filter(Boolean).pop() ?? "";
            if (!starId || !allName.length) throw new TypeError("演员卡身份字段无效");
            return Object.freeze({
                starId, name: allName[0], allName: Object.freeze(allName), avatar: avatarSrc ? new URL(avatarSrc, baseUrl).href : null,
                actressType: anchor?.querySelector(".info")?.textContent?.trim().includes("無碼") ? "uncensored" : "censored", lastCheckTime: null, lastUpdateTime: null,
            });
        });
        const nextHref = document.querySelector(".pagination-next")?.getAttribute("href"), nextUrl = nextHref ? new URL(nextHref, baseUrl).href : null;
        return Object.freeze({ state: "valid", isEmpty: boxes.length === 0, actors: Object.freeze(actors), nextUrl });
    } catch { return Object.freeze({ state: "invalid", isEmpty: false, actors: Object.freeze([]), nextUrl: null }); }
}

/** @param {string} html @param {string} baseUrl */
export function parseJavDbActorSearch(html, baseUrl) {
    return parseJavDbActorCollection(html, baseUrl, { allowEmptySearch: true });
}
