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
