// Profile the real built userscript against the same offline fixtures as startup-performance.
import { chromium } from "@playwright/test";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";

const count = Number(process.argv[2] ?? 10);
if (!Number.isInteger(count) || count < 1 || count > 30) throw new Error("Expected 1–30 tabs");
const concurrent = process.argv.includes("--concurrent");
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ serviceWorkers: "block" });
  await fulfillHostFixtures(context);
  const tabs = [];
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  let prepared = 0;
  async function openTab(index) {
    const page = await context.newPage();
    await page.goto(!concurrent && index % 2 ? "https://www.javbus.com/ABC-123" : "https://javdb.com/v/test-id");
    const session = await context.newCDPSession(page);
    await session.send("Performance.enable");
    await page.evaluate(() => {
      window.longTasks = [];
      window.storageWaitMs = 0;
      const request = navigator.locks.request.bind(navigator.locks);
      navigator.locks.request = (name, ...args) => {
        if (name !== "jhs_storage_mutation_v1") return request(name, ...args);
        const callback = args.pop(), start = performance.now();
        return request(name, ...args, lock => {
          window.storageWaitMs += performance.now() - start;
          return callback(lock);
        });
      };
      new PerformanceObserver(list => window.longTasks.push(...list.getEntries().map(e => e.duration)))
        .observe({ type: "longtask" });
    });
    await injectUserscriptRuntime(page, {
      userscriptTransport: "base64", preserveStorage: index > 0, settingOverrides: { enableLoadReview: "no" },
      beforeUserscriptInjection() {
        if (!concurrent) return;
        if (++prepared === count) release();
        return ready;
      },
    });
    tabs[index] = { page, session };
  }
  if (concurrent) {
    await Promise.all(Array.from({ length: count }, (_, index) => openTab(index)));
  } else {
    for (let index = 0; index < count; index++) await openTab(index);
  }
  await new Promise(resolve => setTimeout(resolve, 1000));
  const metrics = () => Promise.all(tabs.map(async ({ session }) => {
    const { metrics } = await session.send("Performance.getMetrics");
    return Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
  }));
  // Exclude garbage from the initial vendor and fixture injection, then measure idle work.
  await Promise.all(tabs.map(({ session }) => session.send("HeapProfiler.collectGarbage")));
  const start = await metrics();
  await new Promise(resolve => setTimeout(resolve, 3000));
  const end = await metrics();
  const rows = await Promise.all(tabs.map(async ({ page }, i) => ({
    ...await page.evaluate(() => ({
      host: location.hostname, requests: window.__jhsBrowserDiagnostics.requests.length,
      readyMs: window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"],
      appendMs: window.__jhsBrowserDiagnostics.bootstrapPhases.harness["script-append-ms"],
      transportMs: window.__jhsBrowserDiagnostics.bootstrapPhases.harness["script-transport-ms"],
      storageWaitMs: window.storageWaitMs,
      longTasks: window.longTasks.length, maxTaskMs: Math.max(0, ...window.longTasks),
      styleBytes: new TextEncoder().encode([...document.querySelectorAll("style")].map(el => el.textContent).join("")).length,
    })),
    heapBytes: start[i].JSHeapUsedSize,
    idleTaskMs: (end[i].TaskDuration - start[i].TaskDuration) * 1000,
  })));
  const summary = Object.fromEntries(Object.keys(rows[0]).filter(k => k !== "host").map(k => {
    const values = rows.map(row => row[k]).sort((a,b) => a-b);
    return [k, { median: (values[Math.floor((count-1)/2)] + values[Math.floor(count/2)]) / 2, sum: values.reduce((a,b) => a+b, 0) }];
  }));
  console.log(JSON.stringify({ browser: browser.version(), count, concurrent, summary, rows }, null, 2));
} finally {
  await browser.close();
}
