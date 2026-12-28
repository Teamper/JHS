import { createOne115Adapter } from "../src/integrations/one115/manifest.js";
import { OfflineService } from "../src/services/offline-service.js";
import { expect, it, vi } from "vitest";
import { MovieScrapePlanService } from "../src/services/movie-scrape-plan-service.js";
import { MovieMetadataService } from "../src/services/movie-metadata-service.js";
import { MovieNfoUploadService } from "../src/services/movie-nfo-upload-service.js";
import { MovieArtworkService } from "../src/services/movie-artwork-service.js";

const input = { movie: { carNum: "ABC-123" }, pageMetadata: { title: "影片", actors: ["A"], studio: "S", date: "2024-01-01" } };
const video = { name: "ABC-123.mp4", fileId: "5", folderId: "10", accountId: "1" };

function fixture(matches = [video]) {
    const matching = { matchMovie: vi.fn(async () => ({ complete: true, matches })) };
    const metadata = new MovieMetadataService({ movie: {} });
    const resolve = vi.spyOn(metadata, "resolveMetadata");
    const offline = { confirmFileAccount: vi.fn(), uploadSmallFile: vi.fn() };
    const nfo = new MovieNfoUploadService({ matching, metadata, offline });
    const artwork = new MovieArtworkService({ matching, metadata, offline });
    const service = new MovieScrapePlanService({ matching, metadata, nfo, artwork });
    return { service, matching, resolve, nfo, artwork, offline };
}

it("defers metadata until selection and shares one immutable video per preview", async () => {
    const { service, matching, resolve } = fixture([video, { ...video, fileId: "6" }]);
    const selection = await service.preparePreview(input);
    expect(selection.nfoPlan.status).toBe("needs-selection");
    expect(selection.artworkPlan.assets).toEqual([]);
    expect(resolve).not.toHaveBeenCalled();
    const { nfoPlan, artworkPlan } = await service.preparePreview({ ...input, selectedFileId: "6" });
    expect(matching.matchMovie).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenCalledOnce();
    expect(nfoPlan.videoFile.fileId).toBe("6");
    expect(Object.isFrozen(nfoPlan.videoFile)).toBe(true);
    expect(nfoPlan.videoFile).toBe(artworkPlan.videoFile);
    expect(nfoPlan.metadata).toBe(artworkPlan.metadata);
});

it.each(["artwork", "nfo"])("isolates %s generation failures", async kind => {
    const setup = fixture();
    const error = new Error("generation");
    vi.spyOn(setup[kind], "generatePlan").mockRejectedValueOnce(error);
    const preview = await setup.service.preparePreview(input);
    expect(preview[kind + "Error"]).toBe(error);
    expect(preview[kind === "nfo" ? "artworkPlan" : "nfoPlan"].status).toBe("ready");
});

it.each([{ accountId: "2" }, { fileId: "6" }, { name: "renamed.mp4" }, { folderId: "11" }])("rejects changed targets %o for both uploads", async change => {
    const { nfo, artwork, offline, matching } = fixture([{ ...video, ...change }]);
    const request = { ...input, expectedTarget: video };
    await expect(nfo.uploadNfo(request)).rejects.toThrow(/重新预览/);
    await expect(artwork.uploadArtwork({ ...request, items: [] })).rejects.toThrow(/重新预览/);
    expect(matching.matchMovie).toHaveBeenCalledTimes(2);
    expect(offline.uploadSmallFile).not.toHaveBeenCalled();
});

it("reports shared failures without starting either generator and rejects disposed consumers", async () => {
    const { service, matching, nfo, artwork } = fixture();
    const generateNfo = vi.spyOn(nfo, "generatePlan");
    const generateArtwork = vi.spyOn(artwork, "generatePlan");
    matching.matchMovie.mockResolvedValueOnce({ complete: false });
    const result = await service.preparePreview(input);
    expect(result.nfoError.message).toContain("不完整");
    expect(result.artworkError).toBe(result.nfoError);
    let disposed = false;
    const scope = { assertActive() { if (disposed) throw new Error("disposed"); } };
    const pending = service.preparePreview({ ...input, scope });
    disposed = true;
    await expect(pending).rejects.toThrow("disposed");
    expect(generateNfo).not.toHaveBeenCalled();
    expect(generateArtwork).not.toHaveBeenCalled();
});

it.each(["nfo", "artwork"].flatMap(kind => ["missing", "moved", "scan", "init"].map(phase => [kind, phase])))(
    "blocks %s upload if the video parent changes at %s", async (kind, phase) => {
        let parent = phase === "missing" ? undefined : phase === "moved" ? "20" : "10";
        const initialized = vi.fn(), uploaded = vi.fn();
        const adapter = createOne115Adapter({ request: async ({ url }) => {
            const { hostname, pathname } = new URL(url);
            if (pathname === "/offine/downpath") return { data: { state: true, data: [{ user_id: "1", file_id: "10" }] } };
            if (pathname === "/files/file") return { data: { state: true, data: [{
                file_id: video.fileId, file_name: video.name, parent_id: parent, user_id: video.accountId,
            }] } };
            if (pathname === "/files") {
                if (phase === "scan") parent = "20";
                return { data: { state: true, count: 0, cid: "10", data: [] } };
            }
            if (pathname === "/3.0/sampleinitupload.php") {
                initialized();
                if (phase === "init") parent = "20";
                return { data: { state: true, host: "https://sample.oss-cn-hangzhou.aliyuncs.com", object: "test",
                    policy: "test", accessid: "test", callback: "test", signature: "test" } };
            }
            if (hostname.endsWith("aliyuncs.com")) { uploaded(); return { data: { state: true, fid: "9" } }; }
            throw new Error(url);
        } });
        const offline = new OfflineService({ getAdapter: () => adapter });
        const matching = { matchMovie: async () => ({ complete: true, matches: [video] }) };
        const records = new Map();
        const options = { offline, matching, metadata: new MovieMetadataService({ movie: {} }),
            storage: { getValue: key => records.get(key), setValue: (key, value) => records.set(key, value) },
            locks: { request: (_, run) => run() },
            http: { request: async () => ({ data: Uint8Array.from(Buffer.from("ffd8ffc0000b080003000601011100", "hex")).buffer }) } };
        const coverUrl = "https://cdn.test/cover";
        const request = { ...input, expectedTarget: video, pageMetadata: { ...input.pageMetadata, coverUrl },
            items: [{ kind: "fanart", sourceUrl: coverUrl }] };
        const upload = kind === "nfo" ? new MovieNfoUploadService(options).uploadNfo(request)
            : new MovieArtworkService(options).uploadArtwork(request);
        if (phase === "init" || phase === "scan" && kind === "artwork") {
            const result = await upload;
            expect(kind === "nfo" ? result.record.message : result.results[0].error).toContain("重新预览");
        } else await expect(upload).rejects.toThrow("重新预览");
        expect(initialized).toHaveBeenCalledTimes(phase === "init" ? 1 : 0);
        expect(uploaded).not.toHaveBeenCalled();
    });
