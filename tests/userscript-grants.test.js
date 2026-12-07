import { buildSync } from "esbuild";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const { text } = buildSync({
    stdin: {
        resolveDir: fileURLToPath(new URL("..", import.meta.url)),
        contents: `
            import { readUserscriptGrants } from "./src/platform/userscript/grants.js";
            import { UserscriptHttpAdapter } from "./src/platform/userscript/userscript-http-adapter.js";
            import { createUserscriptStorageAdapter } from "./src/platform/userscript/indexeddb-storage-adapter.js";
            const grants = readUserscriptGrants();
            finish(new UserscriptHttpAdapter(grants.GM_xmlhttpRequest), createUserscriptStorageAdapter(localforage, grants));
        `,
    },
    bundle: true,
    format: "iife",
    write: false,
}).outputFiles[0];

it.each(["script scope", "global properties"])("uses GM request and storage grants from %s", async (scope) => {
    const values = new Map();
    const grants = {
        GM_xmlhttpRequest: options => options.onload({ status: 200, responseText: "fixture response" }),
        GM_getValue: (key, fallback) => values.get(key) ?? fallback,
        GM_setValue: (key, value) => values.set(key, value),
        GM_deleteValue: key => values.delete(key),
        GM_listValues: () => [...values.keys()],
    };
    const result = {};
    const context = { finish: (http, storage) => Object.assign(result, { http, storage }), localforage: { createInstance: () => ({}) } };
    if (scope === "script scope") {
        runInNewContext(`(({ ${Object.keys(grants).join(", ")} }) => {\n${text}\n})(grants)`, { ...context, grants });
    } else {
        runInNewContext(text, { ...context, ...grants });
    }
    const { http, storage } = result;
    await expect(http.request({ url: "https://example.test/fixture" })).resolves.toMatchObject({ status: 200, responseText: "fixture response" });
    storage.setValue("fixture", "saved");
    expect(storage.getValue("fixture")).toBe("saved");
    expect(storage.listValues()).toEqual(["fixture"]);
    expect(storage.listenValue("fixture", () => {})).toBeUndefined();
    storage.removeValue("fixture");
    expect(storage.getValue("fixture", "fallback")).toBe("fallback");
});
