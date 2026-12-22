// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createAppContext } from "../src/app/create-app-context.js";
import { SERVICE } from "../src/contracts/tokens.js";
import manifest from "../src/features/external-bridge/one-one-five-manifest.js";
import { IndexedDbStorageAdapter } from "../src/platform/userscript/indexeddb-storage-adapter.js";
import { StorageService } from "../src/services/storage-service.js";
import { create115ScrapeDialog } from "../src/ui/detail/one115-scrape-dialog.js";

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it("shares the mounted 115 preview and refuses to upload after the video moves", async () => {
    vi.stubGlobal("localStorage", globalThis.jsdom.window.localStorage);
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const forage = { keys: async () => [], getItem: async () => null, setItem: vi.fn(), removeItem: vi.fn() };
    const storage = new StorageService(new IndexedDbStorageAdapter(forage, localStorage, (_, fallback) => fallback, vi.fn()));
    const { container, services, rootScope } = createAppContext({ storage, localStorage, layer: {}, gmRequest: vi.fn() });
    try {
        const deps = container.resolveDeclared([], manifest.optionalRequires);
        const file = { accountId: "1", fileId: "2", folderId: "3", name: "ABC-123.mp4" };
        const match = vi.spyOn(services.one115Match, "matchMovie").mockResolvedValue({ complete: true, matches: [file] });
        const resolve = vi.spyOn(services.movieMetadata, "resolveMetadata");
        const confirm = vi.spyOn(services.offline, "confirmFileAccount").mockResolvedValue({ accountId: "1" });
        const upload = vi.spyOn(services.offline, "uploadSmallFile").mockRejectedValue(new Error("unexpected write"));
        const onError = vi.fn();
        const { root } = create115ScrapeDialog({
            document, scope: rootScope, movie: { carNum: "ABC-123" }, onError,
            pageMetadata: { title: "影片", actors: ["A"], studio: "S", date: "2024-01-01", coverUrl: "https://cdn.example.test/cover.jpg" },
            movieNfo: deps[SERVICE.movieNfo], movieArtwork: deps[SERVICE.movieArtwork], movieScrape: deps[SERVICE.movieScrape],
        });
        document.body.append(root);
        const button = () => [...root.querySelectorAll("button")].find(node => node.textContent === "上传 NFO");
        await vi.waitFor(() => expect(button()).toBeDefined());
        expect(match).toHaveBeenCalledTimes(1);
        expect(resolve).toHaveBeenCalledTimes(1);
        expect(onError).not.toHaveBeenCalled();
        match.mockResolvedValue({ complete: true, matches: [{ ...file, folderId: "4" }] });
        button().click();
        await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
        expect(match).toHaveBeenCalledTimes(2);
        expect(confirm).not.toHaveBeenCalled();
        expect(upload).not.toHaveBeenCalled();
    } finally {
        rootScope.dispose();
    }
});
