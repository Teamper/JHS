// @ts-check

/** @typedef {import("../../core/lifecycle-scope.js").LifecycleScope} Scope */
/** @param {{doc:Document,service:import("../../services/javdb-app-service.js").JavDbAppService,scope:Scope,
 * output:HTMLElement,message:HTMLElement,account:HTMLElement,run:(action:(task:Scope)=>Promise<void>)=>Promise<void>,
 * button:(label:string,action:()=>void)=>HTMLButtonElement}} deps */
export function renderConnection({ doc, service, scope, output, message, account, run, button }) {
    if (scope.disposed) return;
    output.replaceChildren();
    /** @param {string} label @param {string} [type] */
    const field = (label, type = "text") => {
        const input = doc.createElement("input");
        input.type = type;
        input.autocomplete = "off";
        input.placeholder = label;
        input.setAttribute("aria-label", label);
        input.className = "jhs-field";
        return input;
    };
    /** @param {string} title */
    const heading = title => {
        const el = doc.createElement("strong");
        el.textContent = title;
        output.append(el);
    };
    /** @param {...HTMLElement} controls */
    const row = (...controls) => {
        const el = doc.createElement("nav");
        el.append(...controls);
        output.append(el);
    };
    const logout = button("退出 App 账号", () => void run(async task => {
        const state = await service.logout();
        if (!task.disposed && !scope.disposed) { account.textContent = state.label; message.textContent = "已清除本地登录会话"; }
    }));
    const connect = () => void run(async task => {
        if (scope.disposed) return;
        output.replaceChildren();
        try {
            await service.checkDevice(task);
        } catch (error) {
            if (!task.disposed && !scope.disposed) row(button("重试连接", connect), logout);
            throw error;
        }
        if (!task.disposed && !scope.disposed) showLogin();
    });
    connect();

    function showLogin() {
        if (scope.disposed) return;
        heading("App 登录");
        const hint = doc.createElement("p");
        hint.textContent = "登录成功后自动启用 App 接口，仅在本机保存加密会话。";
        output.append(hint);
        const user = field("账号"), password = field("密码", "password"), code = field("验证码");
        const image = doc.createElement("img");
        image.alt = "JavDB 图形验证码";
        image.hidden = true;
        let key = "";
        scope.addCleanup(() => { key = password.value = code.value = ""; image.removeAttribute("src"); });
        row(user, password);
        row(button("获取验证码", () => void run(async task => {
            key = code.value = "";
            image.hidden = true;
            const challenge = await service.captcha(task);
            if (task.disposed || scope.disposed) return;
            key = challenge.key;
            image.src = challenge.image;
            image.hidden = false;
            code.focus();
        })), image, code);
        const login = button("登录", () => void run(async task => {
            if (!key || !user.value.trim() || !password.value || !code.value.trim()) throw new Error("请输入账号、密码并完成验证码");
            const form = { username: user.value.trim(), password: password.value, captchaKey: key, captcha: code.value.trim() };
            key = password.value = code.value = "";
            image.hidden = true;
            login.disabled = true;
            try {
                const state = await service.login(form, task);
                if (!task.disposed && !scope.disposed) { account.textContent = state.label; message.textContent = "登录成功，App 接口已启用"; }
            } finally { login.disabled = false; }
        }));
        row(login, button("检查登录", () => void run(async task => {
            const state = await service.check(task);
            if (!task.disposed && !scope.disposed) { account.textContent = state.label; message.textContent = "登录有效"; }
        })));
        row(button("检查连接", connect), logout);
    }
}
