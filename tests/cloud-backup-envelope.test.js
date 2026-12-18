import { expect, it } from "vitest";
import { MANUAL_SETTINGS } from "../src/contracts/manual-settings.js";
import { encryptCloudBackupEnvelope as encrypt, decryptCloudBackupEnvelope as decrypt } from "../src/core/cloud-backup-envelope.js";
import { sanitizeCloudBackupExport, sanitizeCloudBackupImport, buildCloudBackupFilename } from "../src/core/cloud-backup-policy.js";

const pass = " 口令 12345 ";
it("authenticates each independent envelope and rejects unsupported parameters", async () => {
    const payload = { data_version: 4, setting: { themeMode: "dark" } };
    const a = await encrypt(payload, pass, { iterations: 100000 });
    const b = await encrypt(payload, pass);
    expect(a.kdf.salt).not.toBe(b.kdf.salt);
    expect(a.cipher.iv).not.toBe(b.cipher.iv);
    expect(await decrypt(a, pass)).toEqual(payload);
    await expect(decrypt(a, pass.trim())).rejects.toThrow(/口令错误/);
    await expect(decrypt({ ...a, version: 2 }, pass)).rejects.toThrow(/升级/);
    await expect(decrypt({ ...a, ciphertext: (a.ciphertext[0] === "A" ? "B" : "A") + a.ciphertext.slice(1) }, pass)).rejects.toThrow(/损坏/);
    for (const iterations of [99999, 100001, 1000001, 100000.5])
        await expect(decrypt({ ...a, kdf: { ...a.kdf, iterations } }, pass)).rejects.toThrow();
    for (const weak of ["", "short", "       ", null]) await expect(encrypt(payload, weak)).rejects.toThrow(/口令/);
});

it("keeps only reviewed manual settings and scrubs both directions", () => {
    for (const item of MANUAL_SETTINGS) {
        const data = sanitizeCloudBackupImport({ setting: { [item.key]: 1 } });
        expect(Object.hasOwn(data.setting, item.key), item.key).toBe(!item.sensitive && item.syncPolicy !== "excluded" && !/webdav|emby|translat|url$/iu.test(item.key));
    }
    const raw = { setting: { themeMode: "dark", customToken: "x", webDavPassword: "x", embyPassword: "x", trustedLocalOrigins: ["x"] },
        car_list: [{ nested: { apiKey: "x", url: "https://example.org/?OSSAccessKeyId=x", name: "ok" } }], local: "x" };
    const expected = { setting: { themeMode: "dark" }, car_list: [{ nested: { name: "ok" } }] };
    expect(sanitizeCloudBackupExport(raw)).toMatchObject({ data: expected, scrubbedFields: 2 });
    expect(sanitizeCloudBackupImport(raw)).toEqual(expected);
    expect(buildCloudBackupFilename(new Date("2026-02-03T04:05:06Z"), "deadbeef")).toBe("JHS-backup-20260203T040506Z-deadbeef.json");
});
