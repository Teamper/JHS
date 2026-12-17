import { expect, test, vi } from "vitest";
import { JhsError } from "../src/core/jhs-error.js";
import { createCapabilityFallback } from "../src/services/capability-fallback.js";

function setup(error) {
    let time = 1;
    const executor = createCapabilityFallback(() => time);
    const app = vi.fn().mockRejectedValue(error), web = vi.fn(async () => "web");
    const read = (key = "reviews", profile = "one") => executor.execute(key, [
        { source: "app", profile, run: app }, { source: "web", run: web },
    ]);
    return { app, web, read, executor, advance(ms) { time += ms; } };
}
test.each([new DOMException("", "AbortError"), new JhsError("ABORTED", "")])("abort stops the sequence", async error => {
    const { read, web } = setup(error);
    await expect(read()).rejects.toBe(error);
    expect(web).not.toHaveBeenCalled();
});
test.each(["AUTH_REQUIRED", "VIP_REQUIRED", "NOT_FOUND"])("%s never cools down", async code => {
    const { read, app } = setup(new JhsError(code, ""));
    for (let i = 0; i < 5; i++) await read();
    expect(app).toHaveBeenCalledTimes(5);
});
test("three parse failures cool one capability and allow one recovery probe", async () => {
    const { read, app, advance } = setup(new JhsError("PARSE_ERROR", ""));
    for (let i = 0; i < 4; i++) await read();
    expect(app).toHaveBeenCalledTimes(3);
    await read("related");
    expect(app).toHaveBeenCalledTimes(4);
    advance(300000);
    app.mockResolvedValue("app");
    expect(await Promise.all([read(), read()])).toEqual(["app", "web"]);
    expect(await read()).toBe("app");
});
test("rate limits expire after thirty seconds", async () => {
    const { read, app, advance } = setup(new JhsError("RATE_LIMITED", ""));
    await read();
    await read();
    expect(app).toHaveBeenCalledTimes(1);
    advance(30000);
    await read();
    expect(app).toHaveBeenCalledTimes(2);
});
test.each(["protocol-rejected", "upgrade-required"])("%s affects the entire profile until reset", async reason => {
    const { read, app, executor } = setup(new JhsError("INVALID_RESPONSE", "", { details: { reason } }));
    await read();
    await read("related");
    expect(app).toHaveBeenCalledTimes(1);
    await read("related", "two");
    executor.resetCooldown();
    await read();
    expect(app).toHaveBeenCalledTimes(3);
});

test("resets one capability or all cooldowns", async () => {
    const { app, read, executor } = setup(new JhsError("RATE_LIMITED", "429"));
    await read("reviews");
    await read("related");
    executor.reset("reviews");
    await read("reviews");
    await read("related");
    expect(app).toHaveBeenCalledTimes(3);
    executor.reset();
    await read("related");
    expect(app).toHaveBeenCalledTimes(4);
});
