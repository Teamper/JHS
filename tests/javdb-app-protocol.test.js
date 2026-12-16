import { expect, test } from "vitest";
import { JAVDB_APP_PROFILE as profile } from "../src/integrations/javdb-app/protocol/profile.js";
import { buildAppRequest } from "../src/integrations/javdb-app/protocol/request.js";
import { classifyAppResponse, toAppError } from "../src/integrations/javdb-app/protocol/response.js";

test("registration ignores public parameters and uses a frozen profile", async () => {
    for (const value of [profile, profile.application, profile.hosts, profile.origins]) expect(Object.isFrozen(value)).toBe(true);
    const options = { method: "POST", device: profile.application, deviceUuid: "fixture" };
    expect((await buildAppRequest("/v2/devices", { extra: 1 }, options)).body).toBe("");
    const form = new URLSearchParams((await buildAppRequest("/v4/items", { z: 1, a: 2 }, options)).body);
    expect([...form.keys()]).toEqual([...form.keys()].sort());
    expect(form.get("device_uuid")).toBe("fixture");
});
test.each([
    [401, "DeviceExpired", "device-expired"], [403, "Unauthorized", "auth-required"],
    [404, "", "resource-missing"], [429, "", "rate-limited"], [426, "", "upgrade-required"],
    [403, "InvalidSignature", "protocol-rejected"], [200, "private-value", "malformed"],
])("classifies %i %s", (status, action, kind) => {
    const result = classifyAppResponse({ status, data: { action, success: 0 } }, { method: "GET", registration: false });
    expect(result.kind).toBe(kind);
    const error = toAppError(result, { token: "private-token" });
    expect(error.details).toMatchObject({ status, reason: kind });
    expect(JSON.stringify(error)).not.toContain("private");
});
test("startup update notes and empty DELETE are successes", () => {
    const data = { update: { notes: "UpgradeRequired" } };
    expect(classifyAppResponse({ status: 200, data: { success: true, data } }, { method: "GET" })).toMatchObject({ kind: "ok", data });
    expect(classifyAppResponse({ status: 204 }, { method: "DELETE" }).kind).toBe("ok");
});
