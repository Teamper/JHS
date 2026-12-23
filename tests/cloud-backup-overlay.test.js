import { expect, it, vi } from "vitest";
import { mergePortableSettings } from "../src/core/migration.js";
import { PortableBackupService, previewBackupRestore } from "../src/services/portable-backup-service.js";

it("previews an overlay and commits against the latest protected settings", async () => {
    const setting = { themeMode: "dark", custom: 1, webDavPassword: "local", webDavUrl: "local" };
    const incoming = { data_version: 4, setting: { themeMode: "light", webDavPassword: "remote", webDavUrl: "remote" } };
    const options = { settingsMode: "cloud-overlay" };
    const diffData = vi.fn();
    await previewBackupRestore({ exportData: async () => ({ setting }), diffData }, incoming, () => true, options);
    expect(diffData.mock.lastCall[1].setting).toEqual({ ...setting, themeMode: "light" });
    expect(mergePortableSettings(setting, incoming.setting)).toEqual({ themeMode: "light", webDavPassword: "local", webDavUrl: "local" });
    const storage = {
        get: async () => 4,
        readAtomicSnapshot: async () => ({ setting: { exists: true, value: { ...setting, custom: 2 } }, data_version: { exists: true, value: 4 } }),
        commitAtomicBatch: vi.fn(),
    };
    const backup = new PortableBackupService({ storage, coordinator: { runExclusive: action => action() } });
    await backup.importData(incoming, options);
    expect(storage.commitAtomicBatch.mock.lastCall[0].puts.setting).toEqual({ ...setting, themeMode: "light", custom: 2 });
});
