// @ts-check
import { JhsError, isAbortError } from "../../core/jhs-error.js";
import { detectSite } from "../../core/site-context.js";
import { openOwnedDialog } from "../../core/dialog-shell.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { renderConnection } from "./javdb-app-connection.js";

/** @param {string | undefined} text @param {string} fallback */
function safeMessage(text, fallback) {
    const trimmed = typeof text === "string" ? text.trim() : "";
    if (!trimmed || /[\r\n]|bearer\s+[A-Za-z0-9._-]+|device_secret|X-JD-/i.test(trimmed)) return fallback;
    return trimmed;
}

/** @param {unknown} error */
function formatAppError(error) {
    if (isAbortError(error)) return "请求已取消";
    if (error instanceof JhsError) {
        if (error.details?.appReason) return safeMessage(error.message, safeMessage(String(error.details.appReason), "请求失败，请重试"));
        switch (error.details?.reason) {
            case "upgrade-required": return "JavDB App 协议版本需要更新";
            case "protocol-rejected": return "JavDB App 接口拒绝当前请求";
            case "rate-limited": return "请求过于频繁，请稍后再试";
            case "device-expired": return safeMessage(error.message, "设备凭证已失效，请重试连接");
            case "malformed": return safeMessage(error.message, "JavDB App 返回数据格式异常");
        }
        switch (error.code) {
            case "RATE_LIMITED":
            case "CIRCUIT_OPEN":
                return safeMessage(error.message, "请求受限，请稍后再试");
            case "TIMEOUT":
                return safeMessage(error.message, "请求超时，请重试");
            case "CF_BLOCKED":
                return safeMessage(error.message, "触发安全验证，请稍后再试");
            default:
                return safeMessage(error.message, "请求失败，请重试");
        }
    }
    if (error instanceof Error) {
        if (error instanceof TypeError || error instanceof SyntaxError || error instanceof ReferenceError) {
            return "请求处理失败，请重试";
        }
        return safeMessage(error.message, "请求失败，请重试");
    }
    return "请求失败，请重试";
}

export const appLibraryStyles = `
.jhs-app-library{display:grid;gap:var(--jhs-space-3);padding:var(--jhs-space-4);color:var(--jhs-text);font-size:var(--jhs-font-size-md);line-height:var(--jhs-line-height-ui);overflow-wrap:anywhere}
.jhs-app-library nav,.jhs-app-library .app-row{display:flex;align-items:center;flex-wrap:wrap;gap:var(--jhs-space-2)}
.jhs-app-library>nav:first-child{padding-bottom:var(--jhs-space-2);border-bottom:1px solid var(--jhs-border)}
.jhs-app-library>nav:first-child>strong{margin-right:auto}
.jhs-app-library nav strong{color:var(--jhs-text);font-weight:var(--jhs-font-weight-semibold)}
.jhs-app-library p{margin:0;color:var(--jhs-text-muted);font-size:var(--jhs-font-size-sm);line-height:var(--jhs-line-height-ui)}
.jhs-app-library .app-row{padding:var(--jhs-space-2) var(--jhs-space-3);border:1px solid var(--jhs-border);border-radius:var(--jhs-radius-sm);background:var(--jhs-surface);transition:background-color var(--jhs-motion-fast) var(--jhs-ease),border-color var(--jhs-motion-fast) var(--jhs-ease)}
.jhs-app-library .app-row:hover{border-color:var(--jhs-border-strong);background:var(--jhs-surface-hover)}
.jhs-app-library .app-row>:first-child{flex:1 1 12rem;min-width:0}
.jhs-app-library .app-row>span:last-child{color:var(--jhs-text-muted);font-size:var(--jhs-font-size-sm);font-variant-numeric:tabular-nums}
.jhs-app-library .jhs-field{min-width:0;max-width:100%}
.jhs-app-library [role=status]{padding:var(--jhs-space-2) var(--jhs-space-3);border:1px solid var(--jhs-border);border-radius:var(--jhs-radius-sm);background:var(--jhs-surface-2);color:var(--jhs-text-muted);font-size:var(--jhs-font-size-sm)}
.jhs-app-library [role=status]:empty{display:none}
.jhs-app-library .app-results{display:grid;gap:var(--jhs-space-2)}
.jhs-app-library img{max-width:100%;max-height:76px;border:1px solid var(--jhs-border);border-radius:var(--jhs-radius-sm);background:var(--jhs-surface-2)}
@media (max-width: 767px), (pointer: coarse){.jhs-app-library{padding:var(--jhs-space-3)}.jhs-app-library :is(.jhs-btn,.jhs-field){min-height:var(--jhs-touch-target)}}
`;

const sections = [
    ["search", "影片搜索"], ["actorSearch", "演员搜索"], ["listSearch", "清单搜索"],
    ["moviesRanking", "影片排行"], ["actorsRanking", "演员排行"], ["playback", "热播排行"],
    ["top250", "TOP 250"], ["tags", "标签影片"], ["myLists", "我的清单"], ["collectedActors", "收藏演员"],
    ["recent", "最近浏览"], ["want", "想看"], ["watched", "看过"],
];
const entities = new Map([["actors", "actor"], ["makers", "maker"], ["series", "series"], ["lists", "list"]]);

/** @param {{doc:Document,service:import("../../services/javdb-app-service.js").JavDbAppService,owner:LifecycleScope,dialog:any,jquery:any,movie:any,initial:any}} deps */
export function openAppLibrary({ doc, service, owner, dialog, jquery, movie, initial }) {
    const scope = new LifecycleScope("javdb-app:library");
    scope.addCleanup(owner.addCleanup(() => scope.dispose()));
    /** @param {string} tag @param {string} [text] @param {string} [className] */
    function element(tag, text = "", className = "") {
        const el = doc.createElement(tag);
        el.textContent = text;
        el.className = className;
        return el;
    }
    const root = element("section", "", "jhs-app-library jhs-ui"), nav = element("nav"), output = element("div", "", "app-results");
    const message = element("div"), account = element("strong"), tools = element("nav");
    message.setAttribute("role", "status");
    root.append(nav, tools, message, output);
    /** @type {LifecycleScope | undefined} */
    let current;
    /** @type {LifecycleScope | undefined} */
    let viewScope;
    let busy = false;
    /** @param {string} name */
    function resetViewScope(name) {
        viewScope?.dispose();
        const next = viewScope = new LifecycleScope(name);
        const release = scope.addCleanup(() => next.dispose());
        next.addCleanup(release);
        return next;
    }
    /** @param {(task:LifecycleScope)=>Promise<void>} action */
    async function run(action) {
        if (scope.disposed || busy) return;
        current?.dispose();
        const task = current = new LifecycleScope("javdb-app:operation");
        const release = scope.addCleanup(() => task.dispose());
        root.setAttribute("aria-busy", "true");
        message.textContent = "正在加载…";
        try {
            await action(task);
            if (!task.disposed && message.textContent === "正在加载…") message.textContent = "";
        } catch (error) {
            if (!task.disposed) message.textContent = formatAppError(error);
        } finally {
            release();
            task.dispose();
            if (current === task) {
                current = undefined;
                if (!busy) root.removeAttribute("aria-busy");
            }
        }
    }
    scope.addCleanup(() => { current?.dispose(); viewScope?.dispose(); busy = false; root.removeAttribute("aria-busy"); });
    /** @param {string} label @param {()=>void} action */
    function button(label, action) {
        const control = doc.createElement("button");
        control.type = "button";
        control.className = "jhs-btn jhs-btn--secondary";
        control.textContent = label;
        control.onclick = () => { if (!scope.disposed && !busy) action(); };
        return control;
    }
    /** @param {string} label @param {string[][]} entries */
    function select(label, entries) {
        const field = doc.createElement("select");
        field.className = "jhs-field";
        field.setAttribute("aria-label", label);
        for (const [value, text] of entries) {
            const option = doc.createElement("option");
            option.value = value;
            option.textContent = text;
            field.append(option);
        }
        return field;
    }
    const kind = select("浏览分类", sections), period = select("排行周期", [["daily","日榜"],["weekly","周榜"],["monthly","月榜"]]);
    const keyword = doc.createElement("input");
    keyword.className = "jhs-field";
    const search = () => browse({ kind: kind.value, period: period.value, keyword: keyword.value.trim(),
        ...(kind.value === "top250" && keyword.value && { year: keyword.value.trim() }) });
    const controls = () => {
        const k = kind.value;
        const term = /search/i.test(k) || k === "top250";
        keyword.placeholder = k === "top250" ? "年份（可留空）" : "关键词";
        keyword.setAttribute("aria-label", keyword.placeholder);
        tools.replaceChildren(kind, ...(term ? [keyword] : []), ...(/Ranking$|playback/.test(k) ? [period] : []), button("查看", search));
    };
    kind.onchange = () => { if (scope.disposed || busy) return; keyword.value = ""; controls(); };
    keyword.onkeydown = event => { if (!scope.disposed && !busy && event.key === "Enter" && !event.isComposing) search(); };

    /** @param {any} query @param {any} [back] */
    function browse(query, back) {
        void run(async task => {
            const page = query.page || 1;
            const data = await service.browse(query, task);
            if (task.disposed) return;
            const heading = element("nav");
            if (back) heading.append(button("返回", back));
            heading.append(element("strong", data.title));
            output.replaceChildren(heading);
            output.closest(".layui-layer-content")?.scrollTo?.(0, 0);
            if (data.description) output.append(element("p", data.description));
            if (!data.items.length) output.append(element("p", "暂无内容"));
            for (const item of data.items) {
                const row = element("div", "", "app-row");
                const label = [item.number, item.name, item.subtitle].filter(Boolean).join(" · ") || item.id;
                if (item.kind === "movie") {
                    const link = doc.createElement("a");
                    link.href = "https://javdb.com/v/" + encodeURIComponent(item.id);
                    link.target = "_blank";
                    link.rel = "noopener noreferrer";
                    link.textContent = label;
                    link.className = "jhs-link";
                    row.append(link, button("管理", () => manage(item.id, label, () => browse(query, back))));
                } else {
                    row.append(button(label, () => browse({ kind: item.kind, id: item.id }, () => browse(query, back))));
                    if (Number.isFinite(item.movieCount)) row.append(element("span", item.movieCount + " 部"));
                }
                output.append(row);
            }
            const pager = element("nav");
            if (page > 1) pager.append(button("上一页", () => browse({ ...query, page: page - 1 }, back)));
            pager.append(element("span", "第 " + page + " 页"));
            if (data.hasNext) pager.append(button("下一页", () => browse({ ...query, page: page + 1 }, back)));
            output.append(pager);
        });
    }

    /** @param {string} movieId @param {string} label @param {()=>void} back */
    function manage(movieId, label, back) {
        void run(async task => {
            const session = await service.check(task);
            if (task.disposed) return;
            const { revision } = session;
            account.textContent = session.label;
            const [lists, state] = await Promise.all([service.memberships(movieId, task), service.movieState(movieId, task)]);
            if (task.disposed) return;
            const head = element("nav");
            head.append(button("返回", back), element("strong", label));
            output.replaceChildren(head, element("p", "以下操作仅修改 JavDB App 账号「" + session.label + "」。"));
            /** @param {(op:LifecycleScope)=>Promise<any>} operation */
            const save = operation => run(async op => {
                busy = true;
                root.setAttribute("aria-busy", "true");
                try {
                    await operation(op);
                    if (!op.disposed) { busy = false; manage(movieId, label, back); }
                } finally { busy = false; root.removeAttribute("aria-busy"); }
            });
            const marks = element("nav");
            for (const [status, title] of [["want", "想看"], ["watched", "看过"]]) {
                const checked = state !== status;
                marks.append(button((checked ? "标记" : "取消") + title,
                    () => void save(op => service.setState({ movieId, status, checked, revision }, op))));
            }
            output.append(marks, element("strong", "我的清单"));
            if (!lists.length) output.append(element("p", "暂无清单"));
            for (const list of lists) {
                const row = element("div", "", "app-row");
                row.append(element("span", list.name), button(list.checked ? "移出清单" : "加入清单",
                    () => void save(op => service.setMembership({ movieId, listId: list.id, checked: !list.checked, revision }, op))));
                output.append(row);
            }
        });
    }

    function home() {
        current?.dispose();
        resetViewScope("javdb-app:home");
        output.replaceChildren();
        message.textContent = "";
        if (!service.enabled) {
            output.append(element("p", "登录 App 后自动启用。也可以在浏览设置中开启，免账号查看公开内容。"));
            return;
        }
        controls();
        const links = element("nav"), seen = new Set();
        if (initial?.movieId || initial?.carNum) links.append(button("管理本片", () => void run(async task => {
            const ref = initial.movieId ? initial : await movie.resolve({ carNum: initial.carNum, providerId: "javdb" }, { scope: task });
            if (task.disposed) return;
            if (!ref?.movieId) throw new Error("未找到对应的 JavDB 影片");
            manage(ref.movieId, initial.carNum || "当前影片", home);
        })));
        /** @param {string} path @param {string} name */
        const add = (path, name) => {
            const match = path.match(/^\/(actors|makers|series|lists)\/([\w-]+)\/?$/);
            if (!match || seen.has(path) || ["censored", "uncensored", "western"].includes(match[2])) return;
            seen.add(path);
            links.append(button(name, () => browse({ kind: entities.get(match[1]), id: match[2] }, home)));
        };
        if (detectSite(doc.location).isJavDB) add(doc.location.pathname, "当前页面作品");
        for (const link of initial?.root?.querySelectorAll(".movie-panel-info a[href], .jhs-fc2-actors a[href]") ?? []) {
            if (link.protocol === "https:" && detectSite(link.href).isJavDB && link.textContent.trim()) add(link.pathname, link.textContent.trim());
        }
        output.append(links, element("p", "清单、演员、片商及系列作品可通过设备连接浏览。搜索、排行与个人片库需登录 App。"));
    }
    function connection() {
        current?.dispose();
        const connScope = resetViewScope("javdb-app:connection");
        tools.replaceChildren();
        message.textContent = "";
        renderConnection({ doc, service, scope: connScope, output, message, account, run, button });
    }
    nav.append(account, button("浏览", home), button("账号与连接", connection));
    root.style.display = "none";
    doc.body.append(root);
    openOwnedDialog(dialog, scope, { root, type: 1, title: "JavDB App 片库", content: jquery(root), ui: { size: "md", body: "scroll" }, scrollbar: false });
    if (service.enabled) home(); else connection();
    void service.status().then((/** @type {any} */ status) => {
        if (!scope.disposed && !account.textContent) account.textContent = status.label;
    }).catch(() => { if (!scope.disposed) account.textContent = "凭证读取失败"; });
    if (service.enabled && initial?.kind === "list") browse(initial, home);
    return scope;
}
