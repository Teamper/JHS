import { test, expect } from "@playwright/test";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";
import { installSharedGmFixture } from "../harness/shared-gm.js";
import { injectRealLayer } from "../harness/real-layer.js";

test("115 verification outlives a dismissed JavDB detail frame", async ({ page, context }) => {
  await fulfillHostFixtures(context);
  const gm = await installSharedGmFixture(context);
  const inject = target => injectUserscriptRuntime(target, {
    preserveStorage: target !== page,
    settingOverrides: { enable115Offline: true, enable115OfflineVerify: true, offlineProviderMode: "115", enableLoadReview: "no" },
    beforeUserscriptInjection: async () => { await injectRealLayer(target); await gm.attach(target); },
  });
  await page.goto("https://javdb.com/");
  await inject(page);
  await expect(page.locator("html")).toHaveAttribute("data-jhs-115-owner", /.+/);
  await page.evaluate(() => {
    const plugin = window.unsafeWindow.pluginManager.getBean("UnifiedOfflinePlugin");
    plugin.offline.getAccountIdentity = async () => ({ accountId: "7" });
    window.marked = [];
    plugin.verify.afterSubmit = payload => new Promise(resolve => {
      window.finish115 = () => resolve({ status: "verified" });
      window.started115 = payload.carNum;
    });
    plugin.markDownloaded = async movie => { window.marked.push(movie.carNum); return true; };
  });
  const navigation = page.waitForEvent("framenavigated", { predicate: f => f.url().includes("/v/handoff") });
  await page.evaluate(() => window.utils.openPage("https://javdb.com/v/handoff", "ABC-123"));
  const frame = await navigation;
  await frame.waitForLoadState("domcontentloaded");
  await inject(frame);
  await frame.evaluate(async () => {
    const plugin = window.unsafeWindow.pluginManager.getBean("UnifiedOfflinePlugin");
    const provider = plugin.registry.providers.get("115");
    provider.getAvailability = async () => ({ authState: "ready" });
    provider.submit = async () => ({ success: true, taskId: "5", accountId: "7" });
    const button = $("<button>离线</button>").appendTo("body");
    await plugin.submitResource({}, "ed2k://|file|video.mp4|157286400|" + "b".repeat(32) + "|/", button, { carNum: "ABC-123" });
    if (button.text() !== "已提交") throw new Error("Offline submission did not complete " + button.text());
  });
  await page.evaluate(() => document.querySelector('iframe[src*="/v/handoff"]').remove());
  await expect.poll(() => page.evaluate(() => window.started115)).toBe("ABC-123");
  await page.evaluate(() => window.finish115());
  await expect.poll(() => page.evaluate(() => window.marked)).toEqual(["ABC-123"]);
});

for (const kind of ["ed2k", "magnet", "magnet-hash"]) test(`115 ${kind} uses one submission, confirms the cloud name and persists state after frame removal`, async ({ page, context }) => {
  await fulfillHostFixtures(context);
  const gm = await installSharedGmFixture(context);
  const link = kind === "ed2k" ? "ed2k://|file|video.mp4|157286400|" + "b".repeat(32) + "|/" : "magnet:?xt=urn:btih:" + "a".repeat(40);
  const inject = target => injectUserscriptRuntime(target, {
    preserveStorage: target !== page,
    settingOverrides: { enable115Offline: true, enable115OfflineVerify: true, offlineProviderMode: "115", enableLoadReview: "no", oneOneFiveRenameTemplate: "${code}" },
    beforeUserscriptInjection: async () => {
      await injectRealLayer(target);
      await gm.attach(target);
      await target.evaluate(({ kind, link }) => {
        const send = window.GM_xmlhttpRequest;
        let name = kind === "ed2k" ? "video.mp4" : "ABC-123-LTX.mp4";
        window.calls115 = [];
        window.pages115 = [];
        window.GM_xmlhttpRequest = options => {
          const url = new URL(options.url);
          if (!/(^|\.)115\.com$/.test(url.hostname)) return send(options);
          const action = url.searchParams.get("ac") || url.pathname;
          window.calls115.push(action);
          let response;
          switch (action) {
            case "space": response = { sign: "fixture", time: 42, uid: "7" }; break;
            case "/offine/downpath": response = { state: true, data: [{ user_id: "7", file_id: "999" }] }; break;
            case "add_task_url": response = kind === "magnet-hash" ? { state: true, info_hash: "a".repeat(40) } : { state: true, task_id: "5" }; break;
            case "task_lists": {
              const page = Number(url.searchParams.get("page"));
              window.pages115.push(page);
              const pages = kind === "magnet-hash" ? 7 : 1;
              response = { state: true, page, page_count: pages, total: pages, tasks: [page === 1
                ? { task_id: "5", url: link, info_hash: "a".repeat(40), status: window.frameGone ? 2 : 1,
                    file_id: kind === "ed2k" ? "101" : "222", wp_path_id: "999" }
                : { task_id: "other-" + page, info_hash: String(page).repeat(40), status: 2 }] };
              break;
            }
            case "/files": {
              const cid = kind === "ed2k" ? "999" : "222";
              response = { state: true, count: 1, path: [{ cid, pid: kind === "ed2k" ? "0" : "999" }],
                data: [{ fid: "101", cid, n: name, s: 157286400 }] };
              break;
            }
            case "/files/file": response = { state: true, data: [{ file_id: "101", parent_id: kind === "ed2k" ? "999" : "222", file_name: name }] }; break;
            case "/files/edit": {
              const params = new URLSearchParams(options.data);
              if (params.get("fid") === "101") name = params.get("file_name");
              window.edited115 = name;
              response = { state: true };
              break;
            }
            default: response = { state: false };
          }
          const text = JSON.stringify(response);
          queueMicrotask(() => options.onload({ status: 200, response: options.responseType === "text" ? text : response, responseText: text, finalUrl: options.url }));
          return { abort() {} };
        };
      }, { kind, link });
    },
  });
  await page.goto("https://javdb.com/");
  await inject(page);
  await expect(page.locator("html")).toHaveAttribute("data-jhs-115-owner", /.+/);
  const navigation = page.waitForEvent("framenavigated", { predicate: f => f.url().includes("/v/flow") });
  await page.evaluate(() => window.utils.openPage("https://javdb.com/v/flow", "ABC-123"));
  const frame = await navigation;
  await frame.waitForLoadState("domcontentloaded");
  await inject(frame);
  const calls = await frame.evaluate(async link => {
    const plugin = window.unsafeWindow.pluginManager.getBean("UnifiedOfflinePlugin");
    await plugin.submitResource({}, link, $("<button>离线</button>").appendTo("body"), { carNum: "ABC-123" });
    return window.calls115;
  }, link);
  expect(calls.filter(action => action === "add_task_url")).toHaveLength(1);
  await expect.poll(() => page.evaluate(() => window.calls115.includes("task_lists"))).toBe(true);
  await page.evaluate(() => {
    document.querySelector('iframe[src*="/v/flow"]').remove();
    window.frameGone = true;
  });
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem("jhs_115_verification_v1"))), { timeout: 15000 })
    .toMatchObject({ code: "VERIFIED", renameCode: "RENAMED", marked: true });
  if (kind === "magnet-hash") expect(await page.evaluate(() => window.pages115.slice(-8))).toEqual([1, 2, 3, 4, 5, 6, 7, 1]);
  expect(await page.evaluate(() => window.calls115.includes("add_task_url"))).toBe(false);
  expect(await page.evaluate(async () => ({
    name: window.edited115, writes: window.calls115.filter(action => action === "/files/edit").length,
    downloaded: (await window.stateService.getState("ABC-123")).stateFlags.downloaded,
  }))).toEqual({ name: "ABC-123.mp4", writes: 1, downloaded: true });
});
