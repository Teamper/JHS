// @ts-check
import { getIcon } from "../../core/icons.js";
import { openOwnedDialog } from "../../core/dialog-shell.js";
import { observeDocumentElements } from "../../core/document-element-observer.js";
import { mountEnhancementAction } from "../../ui/detail/enhancement-actions.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { readOwnedMovieContext } from "../../core/movie-context.js";

export const MOVIE_LISTS_STYLES = `
.jhs-movie-lists{padding:var(--jhs-space-4);box-sizing:border-box;display:grid;gap:var(--jhs-space-3);color:var(--jhs-text)}
.jhs-list-controls,.jhs-list-task-actions{display:flex;flex-wrap:wrap;gap:var(--jhs-space-2);align-items:center}
.jhs-list-directory,.jhs-list-range,.jhs-list-task-results{max-height:220px;overflow:auto;overscroll-behavior:contain}
.jhs-list-directory{display:grid;gap:var(--jhs-space-2);padding:var(--jhs-space-2);border:1px solid var(--jhs-border);border-radius:var(--jhs-radius-md)}
.jhs-list-directory-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:var(--jhs-space-2);align-items:center}
.jhs-list-directory label{display:flex;gap:var(--jhs-space-2);align-items:center;overflow-wrap:anywhere;cursor:pointer}
.jhs-list-task{display:grid;gap:var(--jhs-space-2);padding:var(--jhs-space-3);border:1px solid var(--jhs-border);border-radius:var(--jhs-radius-md)}
.jhs-list-task summary,.jhs-list-task p{overflow-wrap:anywhere}
`;

export class MovieListsController {
    /** @param {{host:any, service:any, scope:LifecycleScope, dialog:any, ui:any}} options */
    constructor(options) {
        this.host = options.host;
        this.service = options.service;
        this.scope = options.scope;
        this.dialog = options.dialog;
        this.ui = options.ui;
        this.document = /** @type {Document} */ (this.host.document);
        this.viewScope = /** @type {LifecycleScope|null} */ (null);
    }
    start() {
        /** @type {Map<Element,{button:HTMLButtonElement,scope:LifecycleScope}>} */ const entries = new Map();
        const scan = () => {
            const targets = [...this.document.querySelectorAll("[data-jhs-movie-code]")];
            const native = this.host.readMovieRef();
            const detail = this.host.detectRoute() === "detail" ? this.host.locateDetailSlots()?.summary || this.host.locateDetailRoot() : null;
            if (detail && native?.stateEligibility?.eligible) targets.push(detail);
            for (const [element, entry] of entries) if (!element.isConnected || !entry.button.isConnected || !targets.includes(element)) { entry.scope.dispose(); entries.delete(element); }
            for (const element of targets) {
                if (entries.has(element)) continue;
                const scope = new LifecycleScope("lists:entry"), release = this.scope.addCleanup(() => scope.dispose());
                const button = this.document.createElement("button");
                button.type = "button";
                button.className = "jhs-btn jhs-btn--secondary";
                button.textContent = "JavDB 清单";
                scope.listen(button,"click",() => {
                    const context = readOwnedMovieContext(element);
                    const id = context?.movieId;
                    const movie = context ? {carNum:context.carNum,url:typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? `${this.document.location.origin}/v/${id}` : context.detailUrl} : this.host.readMovieRef();
                    void this.open([movie]).catch(error => { if (!scope.disposed) this.dialog.alert(error.message || "清单打开失败，请重试", { ui: { size: "sm", body: "scroll" } }); });
                });
                mountEnhancementAction(element, button, scope);
                entries.set(element,{button,scope});
                scope.addCleanup(() => { button.remove(); release(); });
            }
        };
        scan();
        observeDocumentElements(this.scope, this.document.body, scan);
        this.scope.addCleanup(() => { for (const entry of entries.values()) entry.scope.dispose(); entries.clear(); });
    }
    /** @param {any[]} [movies] @param {() => Promise<boolean>} [login] */
    async open(movies = [], login) {
        if (this.viewScope && !this.viewScope.disposed) return;
        const scope = new LifecycleScope("lists:workspace");
        this.viewScope = scope;
        const release = this.scope.addCleanup(() => scope.dispose());
        scope.addCleanup(release);
        const root = this.document.createElement("section");
        root.className = "jhs-movie-lists jhs-ui";
        const status = this.document.createElement("p"), controls = this.document.createElement("div"), directory = this.document.createElement("div"), summary = this.document.createElement("p"), taskArea = this.document.createElement("section");
        const accountControls = this.document.createElement("div");
        for (const element of [status, accountControls, directory, summary, taskArea]) element.setAttribute("data-content-sensitive", "");
        status.setAttribute("role", "status");
        status.textContent = "正在核对网页账号";
        controls.className = accountControls.className = "jhs-list-controls";
        controls.append(accountControls);
        directory.className = "jhs-list-directory jhs-scrollbar";
        summary.setAttribute("role", "status");
        summary.hidden = true;
        const search = this.document.createElement("input"), movieSelect = this.document.createElement("select"), mode = this.document.createElement("select");
        search.type = "search";
        search.className = "jhs-field";
        search.placeholder = "搜索现有清单";
        search.setAttribute("aria-label", "搜索现有清单");
        movieSelect.className = mode.className = "jhs-field";
        movieSelect.setAttribute("aria-label", "查看此影片的成员状态");
        mode.setAttribute("aria-label", "目标成员状态");
        for (const [value, text] of [["add", "加入所选清单"], ["remove", "移出所选清单"]]) { const option = this.document.createElement("option"); option.value = value; option.textContent = text; mode.append(option); }
        const button = (/** @type {string} */ label, /** @type {()=>any} */ action, /** @type {HTMLElement} */ parent) => {
            const node = this.document.createElement("button");
            node.type = "button";
            node.className = "jhs-btn jhs-btn--secondary";
            node.textContent = label;
            scope.listen(node, "click", () => Promise.resolve().then(action).catch(error => { if (!scope.disposed) { status.className = "jhs-field-error"; status.textContent = error.message || "清单操作失败"; } }));
            parent.append(node);
            return node;
        };
        /** @type {any} */ let access = null;
        /** @type {Map<string, any>} */ const taskViews = new Map();
        const renderTask = (/** @type {any} */ progress) => {
            const task = progress.task;
            if (scope.disposed || !access?.account || task.accountFingerprint !== access.account.fingerprint) return;
            let view = taskViews.get(task.id);
            if (!view) {
                const section = this.document.createElement("details"), title = this.document.createElement("summary"), counts = this.document.createElement("p"), pause = this.document.createElement("p"), actions = this.document.createElement("div"), results = this.document.createElement("ul");
                section.className = "jhs-list-task";
                pause.className = "jhs-field-error";
                pause.hidden = true;
                actions.className = "jhs-list-task-actions";
                results.className = "jhs-list-task-results jhs-scrollbar";
                const range = this.document.createElement("details"), caption = this.document.createElement("summary"), members = this.document.createElement("ul");
                caption.textContent = "查看任务影片与清单";
                members.className = "jhs-list-range jhs-scrollbar";
                for (const name of [...task.movies.map((/** @type {any} */ movie) => movie.carNum), ...task.lists.map((/** @type {any} */ list) => list.name)]) {
                    const item = this.document.createElement("li"); item.setAttribute("data-jhs-library-code", ""); item.textContent = name; members.append(item);
                }
                range.append(caption,members);
                section.append(title, counts, pause, range, actions, results);
                const resume = button("核对状态并继续", async () => {
                    let paused = false;
                    try {
                        const result = await this.service.resume(task.id);
                        paused = Boolean(result?.task?.pause);
                        if (paused && !scope.disposed && result.task.pause?.message) {
                            status.className = "jhs-field-error";
                            status.textContent = result.task.pause.message;
                        }
                    } finally {
                        if (!scope.disposed) await Promise.all(paused ? [refreshTasks()] : [refreshTasks(), loadDirectory()]);
                    }
                }, actions);
                const stop = button("停止并等待结算", () => this.service.stop(task.id), actions);
                section.open = task.state === "running" || Boolean(task.pause);
                taskArea.append(section);
                view = { section, title, counts, pause, resume, stop, results, rows:new Map() };
                taskViews.set(task.id, view);
            }
            const stateLabel = task.state === "complete" ? "完成" : task.state === "running" ? "执行中" : task.state === "account-changed" ? "账号待核对" : task.pause ? "已暂停" : "可恢复";
            view.title.textContent = `${task.checked ? "加入" : "移出"} ${task.movies.length} 部影片 × ${task.lists.length} 个清单 · ${task.accountLabel || "网页账号"} · ${stateLabel}`;
            view.counts.textContent = `成功 ${progress.counts.success}，失败 ${progress.counts.failed}，待确认 ${progress.counts.unknown}，未开始 ${progress.counts.unstarted}`;
            view.pause.hidden = !task.pause?.message;
            view.pause.textContent = task.pause?.message || "";
            if (task.pause) view.section.open = true;
            view.resume.disabled = task.state === "running" || task.state === "complete";
            view.stop.disabled = task.state !== "running";
            for (const result of progress.results) {
                let row = view.rows.get(result.key);
                if (!row) { row = this.document.createElement("li"); row.setAttribute("data-jhs-library-code", ""); view.results.append(row); view.rows.set(result.key,row); }
                const [movie, list] = result.key.split("/").map(Number);
                const labels = /** @type {Record<string,string>} */ ({success:"成功",failed:"失败",unknown:"待确认",checking:"核对中",submitting:"提交中"});
                row.textContent = `${task.movies[movie].carNum} · ${task.lists[list].name} · ${labels[result.state]} ${result.message || ""}`;
            }
        };
        scope.listen(this.service, "lists.progress", event => renderTask(/** @type {CustomEvent} */ (event).detail));
        const refreshTasks = async () => {
            const fingerprint = access?.account?.fingerprint;
            if (!fingerprint) return;
            for (const task of await this.service.listTasks()) {
                scope.assertActive();
                if (fingerprint !== access?.account?.fingerprint) return;
                if (task.accountFingerprint !== fingerprint) continue;
                try { renderTask(await this.service.inspect(task)); }
                catch { if (!scope.disposed) { status.className = "jhs-field-error"; status.textContent = "部分清单恢复记录无法安全读取，已保留记录"; } }
            }
        };
        root.append(status, controls, directory, summary, taskArea);
        root.style.display = "none";
        this.document.body.append(root);
        openOwnedDialog(this.dialog, scope, { root, type: 1, title: login ? "JavDB 清单" : "JavDB 现有清单",
            content: this.ui.jquery(root), ui: { size: login ? "form" : "lg", body: "scroll" }, scrollbar: false });
        /** @type {any[]} */ let selectedMovies = [];
        /** @type {Array<{carNum:string,reason:string}>} */ let skippedMovies = [];
        /** @type {any[]} */ let lists = [];
        /** @type {Map<string,{root:HTMLElement,input:HTMLInputElement,text:HTMLElement,link:HTMLAnchorElement,dispose:()=>void}>} */ const rows = new Map();
        /** @type {Set<string>} */ const selectedLists = new Set();
        let generation = 0, directoryGeneration = 0, busy = false;
        const updateSelection = () => {
            if (!commit) return;
            commit.disabled = busy || directory.hidden || !access?.writable || !selectedMovies.length || !selectedLists.size;
            summary.hidden = directory.hidden || !selectedLists.size;
            summary.textContent = `${mode.value === "add" ? "加入" : "移出"} ${selectedMovies.length} 部影片 · ${selectedLists.size} 个清单`;
        };
        const filter = () => { for (const [key, row] of rows) row.root.hidden = !lists.find(list => list.id === key)?.name.toLowerCase().includes(search.value.trim().toLowerCase()); };
        const load = async () => {
            const current = ++generation;
            const previousFingerprint = access?.account?.fingerprint;
            access = null;
            directory.hidden = taskArea.hidden = true;
            updateSelection();
            taskViews.clear();
            taskArea.replaceChildren();
            if (signIn) signIn.hidden = refreshAccount.hidden = accountControls.hidden = true;
            status.className = "";
            status.textContent = "正在核对账号与清单目录";
            try {
                const nextAccess = await this.service.access(scope);
                scope.assertActive();
                if (current !== generation) return;
                if (previousFingerprint !== nextAccess.account?.fingerprint) selectedLists.clear();
                access = nextAccess;
                if (signIn && !access.account) {
                    signIn.hidden = false;
                    status.textContent = "登录 JavDB 后可查看和管理当前账号的清单";
                    return;
                }
                const partition = this.service.partitionMovies(movies, access.origin);
                selectedMovies = partition.movies;
                skippedMovies = partition.skipped;
                movieSelect.replaceChildren();
                for (const movie of selectedMovies) { const option = this.document.createElement("option"); option.value = movie.videoId; option.textContent = movie.carNum; movieSelect.append(option); }
                movieSelect.disabled = !selectedMovies.length;
                await Promise.all([loadDirectory(), refreshTasks()]);
                if (!scope.disposed && current === generation) {
                    taskArea.hidden = false;
                    if (signIn) refreshAccount.hidden = accountControls.hidden = false;
                    status.className = "";
                    const summary = movies.length ? `已选 ${selectedMovies.length} 部影片` : `${lists.length} 个清单`;
                    status.textContent = `${access.account?.label || "账号未核对"}。${access.reason || summary}${skippedMovies.length ? `，已跳过 ${skippedMovies.length} 部来源不匹配的影片` : ""}`;
                }
            } catch (error) {
                if (scope.disposed || current !== generation) return;
                refreshAccount.hidden = false;
                status.className = "jhs-field-error";
                status.textContent = /** @type {Error} */ (error).message;
            }
        };
        const loadDirectory = async (keepVisible = false) => {
            if (!access) return;
            const requested = access, current = ++directoryGeneration, videoId = movieSelect.value || null;
            if (!keepVisible) directory.hidden = true;
            updateSelection();
            const result = await this.service.directory(requested, videoId, scope);
            if (scope.disposed || current !== directoryGeneration || requested !== access) return;
            lists = result;
            for (const [key,row] of rows) if (!lists.some(list => list.id === key)) { row.dispose(); row.root.remove(); rows.delete(key); selectedLists.delete(key); }
            for (const list of lists) {
                let row = rows.get(list.id);
                if (!row) {
                    const root = this.document.createElement("div"), label = this.document.createElement("label"), input = this.document.createElement("input"), text = this.document.createElement("span"), link = this.document.createElement("a");
                    root.className = "jhs-list-directory-row";
                    link.className = "jhs-btn jhs-btn--ghost jhs-icon-btn";
                    link.innerHTML = getIcon("arrow-up-right");
                    link.target = "_blank";
                    link.rel = "noopener noreferrer";
                    input.type = "checkbox";
                    input.hidden = !movies.length;
                    input.className = "jhs-checkbox";
                    label.append(input, text);
                    root.append(label, link);
                    directory.append(root);
                    const dispose = scope.listen(input, "change", () => {
                        if (input.checked) selectedLists.add(list.id); else selectedLists.delete(list.id);
                        updateSelection();
                    });
                    row = { root, input, text, link, dispose };
                    rows.set(list.id, row);
                }
                row.link.href = new URL("/lists/" + encodeURIComponent(list.id), requested.origin).href;
                row.link.setAttribute("aria-label", `打开清单 ${list.name}`);
                row.link.title = "在新标签页打开清单";
                row.input.disabled = list.disabled || !access.writable || !selectedMovies.length;
                if (row.input.disabled) selectedLists.delete(list.id);
                row.input.checked = selectedLists.has(list.id);
                row.text.textContent = `${list.name}${list.count == null ? "" : ` · ${list.count} 部`}${videoId ? list.checked ? " · 已加入当前影片" : " · 未加入当前影片" : ""}${list.disabled ? " · 不可操作" : ""}`;
            }
            filter();
            directory.hidden = false;
            updateSelection();
        };
        const commit = movies.length ? button("提交清单更改", async () => {
            if (!commit || commit.disabled || scope.disposed) return;
            const input = {
                movies: [...selectedMovies], lists: lists.filter(list => selectedLists.has(list.id)),
                checked: mode.value === "add", expectedAccount: access.account.fingerprint,
            };
            busy = true;
            commit.setAttribute("aria-busy", "true");
            updateSelection();
            let paused = false;
            try {
                const task = await this.service.createTask(input, scope);
                if (!scope.disposed) {
                    const result = await this.service.resume(task.id);
                    paused = Boolean(result?.task?.pause);
                    if (paused && !scope.disposed && result.task.pause?.message) {
                        status.className = "jhs-field-error";
                        status.textContent = result.task.pause.message;
                    }
                }
            } finally {
                try {
                    if (!scope.disposed) await Promise.all(paused ? [refreshTasks()] : [refreshTasks(), loadDirectory(true)]);
                } finally {
                    busy = false;
                    if (!scope.disposed) {
                        commit.removeAttribute("aria-busy");
                        updateSelection();
                    }
                }
            }
        }, accountControls) : null;
        commit?.classList.replace("jhs-btn--secondary", "jhs-btn--primary");
        updateSelection();
        button("清除已完成记录", async () => {
            const fingerprint = access?.account?.fingerprint;
            if (!fingerprint) return;
            const removed = await this.service.clearCompleted(fingerprint, scope);
            if (scope.disposed) return;
            taskArea.replaceChildren();
            taskViews.clear();
            await refreshTasks();
            status.textContent = "已清除 " + removed + " 条完成记录";
        }, accountControls);
        accountControls.prepend(search, ...(movies.length ? [movieSelect, mode] : []));
        const signIn = login ? button("登录 JavDB", async () => {
            if (!signIn || signIn.disabled) return;
            signIn.disabled = true;
            try { if (await login() && !scope.disposed) await load(); }
            finally { signIn.disabled = false; }
        }, controls) : null;
        if (signIn) {
            signIn.classList.remove("jhs-btn--secondary");
            signIn.classList.add("jhs-btn--primary");
        }
        const refreshAccount = button("刷新账号与目录", load, controls);
        button("刷新恢复记录", refreshTasks, accountControls);
        scope.listen(search,"input",filter);
        scope.listen(movieSelect, "change", () => { void loadDirectory().catch(error => { if (!scope.disposed) status.textContent = error.message; }); });
        scope.listen(mode, "change", updateSelection);
        await load();
    }
}
