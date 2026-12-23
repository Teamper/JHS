// @vitest-environment jsdom
import jquery from "jquery";
import { JavDbHostAdapter } from "../src/platform/hosts/javdb-host-adapter.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DependencyContainer } from "../src/app/dependency-container.js";
import { FeatureRuntime } from "../src/app/feature-runtime.js";
import { CommandRegistry } from "../src/app/command-registry.js";
import { PORT, SERVICE } from "../src/contracts/tokens.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { DiagnosticsService } from "../src/services/diagnostics-service.js";
import oneOneFiveManifest from "../src/features/external-bridge/one-one-five-manifest.js";
import { OneOneFiveMatchController } from "../src/features/external-bridge/one-one-five-match-controller.js";
import { create115ScrapeDialog, ONE115_SCRAPE_STYLES } from "../src/ui/detail/one115-scrape-dialog.js";

beforeEach(() => {
    document.body.replaceChildren();
    document.head.replaceChildren();
});

function createMetadata(overrides = {}) {
    return {
        carNum: "ABC-123",
        title: "示例影片标题",
        releaseDate: "2024-05-01",
        durationMinutes: 120,
        actors: ["演员甲", "演员乙"],
        studio: "示例片商",
        sourceIds: ["javdb"],
        ...overrides,
    };
}

function createReadyPlans(fileId = "101", name = "ABC-123.mp4", overrides = {}) {
    const metadata = createMetadata(overrides.metadata);
    const stem = name.replace(/\.[^.]+$/, "");
    return {
        nfoPlan: {
            status: "ready",
            accountId: "1",
            videoFile: { fileId, name, folderId: "10", accountId: "1", size: 1024 },
            filename: `${stem}.nfo`,
            folderId: "10",
            size: 256,
            metadata,
            xml: `<?xml version="1.0" encoding="utf-8"?>\n<movie><title>${metadata.title}</title></movie>\n`,
            ...overrides.nfoPlan,
        },
        artworkPlan: {
            status: "ready",
            accountId: "1",
            videoFile: { fileId, name, folderId: "10", accountId: "1", size: 1024 },
            folderId: "10",
            candidates: overrides.candidates ?? [{ fileId, name, folderId: "10", accountId: "1", size: 1024 }],
            metadata,
            assets: overrides.assets ?? [
                { kind: "poster", sourceUrl: "https://cdn.example.test/cover.jpg", suggestedCrop: "right-half", filenameStem: `${stem}-poster` },
                { kind: "fanart", sourceUrl: "https://cdn.example.test/cover.jpg", suggestedCrop: "none", filenameStem: `${stem}-fanart` },
            ],
            ...overrides.artworkPlan,
        },
    };
}

function createMockServices() {
    const movieNfo = {
        preparePlan: vi.fn(),
        uploadNfo: vi.fn(),
        listRecords: vi.fn(async () => []),
        reconcileRecord: vi.fn(),
    };
    const movieArtwork = {
        preparePlan: vi.fn(),
        uploadArtwork: vi.fn(),
        listRecords: vi.fn(async () => []),
        reconcileRecord: vi.fn(),
    };
    return { movieNfo, movieArtwork };
}

describe("one115 scrape dialog UI", () => {
    it("shows explicit selector for CD1/CD2 needs-selection without auto-uploading, then loads plans on selection", async () => {
        const scope = new LifecycleScope("scrape-needs-selection");
        const candidates = [
            { fileId: "1", name: "ABC-123-CD1.mp4", folderId: "10", accountId: "1", size: 1000 },
            { fileId: "2", name: "ABC-123-CD2.mp4", folderId: "10", accountId: "1", size: 2000 },
        ];
        const { movieNfo, movieArtwork } = createMockServices();
        movieNfo.preparePlan
            .mockResolvedValueOnce({ status: "needs-selection", accountId: "1", candidates, metadata: createMetadata(), reason: "疑似分卷视频" })
            .mockResolvedValueOnce(createReadyPlans("2", "ABC-123-CD2.mp4").nfoPlan);
        movieArtwork.preparePlan
            .mockResolvedValueOnce({ status: "needs-selection", accountId: "1", candidates, metadata: createMetadata(), reason: "疑似分卷视频", assets: [] })
            .mockResolvedValueOnce(createReadyPlans("2", "ABC-123-CD2.mp4", { candidates }).artworkPlan);

        try {
            const view = create115ScrapeDialog({
                document, scope, movie: { carNum: "ABC-123" }, pageMetadata: {}, movieNfo, movieArtwork,
            });
            document.body.append(view.root);

            await vi.waitFor(() => {
                const select = view.root.querySelector('[data-jhs-scrape-section="target"] select.jhs-select-source');
                expect(select).not.toBeNull();
                expect(select.value).toBe("");
            });
            expect(view.root.textContent).toContain("疑似分卷视频");
            expect(view.root.querySelector('[data-jhs-scrape-section="nfo"]').hidden).toBe(true);
            expect(view.root.querySelector('[data-jhs-scrape-section="artwork"]').hidden).toBe(true);
            expect(movieNfo.uploadNfo).not.toHaveBeenCalled();
            expect(movieArtwork.uploadArtwork).not.toHaveBeenCalled();

            const select = /** @type {HTMLSelectElement} */ (view.root.querySelector('[data-jhs-scrape-section="target"] select.jhs-select-source'));
            select.value = "2";
            select.dispatchEvent(new Event("change"));

            await vi.waitFor(() => {
                expect(view.root.querySelector('[data-jhs-scrape-section="nfo"]').hidden).toBe(false);
                expect(view.root.querySelector('[data-jhs-scrape-section="artwork"]').hidden).toBe(false);
            });
            expect(movieNfo.preparePlan).toHaveBeenLastCalledWith(expect.objectContaining({ selectedFileId: "2" }));
            expect(movieArtwork.preparePlan).toHaveBeenLastCalledWith(expect.objectContaining({ selectedFileId: "2" }));
            expect(view.root.querySelector('[data-jhs-scrape-section="target"]').textContent).toContain("ABC-123-CD2.mp4");
            expect(view.root.querySelector('[data-jhs-scrape-section="nfo"]').textContent).toContain("ABC-123-CD2.nfo");
            expect(movieNfo.uploadNfo).not.toHaveBeenCalled();
            expect(movieArtwork.uploadArtwork).not.toHaveBeenCalled();
        } finally {
            scope.dispose();
        }
    });

    it("renders NFO metadata and XML safely via textContent and supports success, skipped, and pending reconcile", async () => {
        const scope = new LifecycleScope("scrape-nfo");
        const { movieNfo, movieArtwork } = createMockServices();
        const xssTitle = '<script>window.__xss=1</script><img src=x onerror=alert(1)>';
        const xssActor = '<svg onload=alert(2)>演员';
        const { nfoPlan, artworkPlan } = createReadyPlans("101", "ABC-123.mp4", {
            metadata: { title: xssTitle, actors: [xssActor], studio: "<b>Studio</b>" },
            nfoPlan: {
                xml: `<?xml version="1.0"?>\n<movie><title>&lt;script&gt;alert(1)&lt;/script&gt;</title></movie>`,
            },
        });
        movieNfo.preparePlan.mockResolvedValue(nfoPlan);
        movieArtwork.preparePlan.mockResolvedValue(artworkPlan);

        try {
            const view = create115ScrapeDialog({
                document, scope, movie: { carNum: "ABC-123" }, pageMetadata: {}, movieNfo, movieArtwork,
            });
            document.body.append(view.root);

            await vi.waitFor(() => expect(view.root.querySelector('[data-jhs-scrape-section="nfo"]').hidden).toBe(false));
            const nfoSection = view.root.querySelector('[data-jhs-scrape-section="nfo"]');
            const details = nfoSection.querySelector("details");
            expect(details.open).toBe(false);
            expect(nfoSection.querySelectorAll("script, svg, img[onerror]")).toHaveLength(0);
            expect(nfoSection.textContent).toContain(xssTitle);
            expect(nfoSection.textContent).toContain(xssActor);
            expect(nfoSection.querySelector("pre").textContent).toContain("<title>&lt;script&gt;alert(1)&lt;/script&gt;</title>");

            const uploadBtn = [...nfoSection.querySelectorAll("button")].find(b => b.textContent === "上传 NFO");
            // 1) pending -> reconcile -> success
            const pendingRecord = { key: "k1", state: "pending", message: "上传响应已返回，远端文件尚待核实", filename: "ABC-123.nfo", kind: "movie-nfo", videoFileId: "101" };
            movieNfo.uploadNfo.mockResolvedValueOnce({ record: pendingRecord, filename: "ABC-123.nfo", folderId: "10", accountId: "1", size: 256, metadata: nfoPlan.metadata });
            movieNfo.reconcileRecord.mockResolvedValueOnce({ ...pendingRecord, state: "success", message: "已核实上传完成" });

            uploadBtn.click();
            await vi.waitFor(() => expect(nfoSection.textContent).toContain("待核验"));
            const reconcileBtn = [...nfoSection.querySelectorAll("button")].find(b => b.textContent === "重新核验");
            expect(reconcileBtn).toBeDefined();

            reconcileBtn.click();
            await vi.waitFor(() => expect(nfoSection.textContent).toContain("已核实上传完成"));
            expect(movieNfo.reconcileRecord).toHaveBeenCalledWith(pendingRecord, expect.objectContaining({ scope: expect.any(LifecycleScope) }));
            expect([...nfoSection.querySelectorAll("button")].some(b => b.textContent === "重新核验")).toBe(false);
            expect(uploadBtn.disabled).toBe(true);
            expect(nfoSection.textContent).toContain("同名文件默认跳过");
        } finally {
            scope.dispose();
        }
    });

    it("supports artwork HTTPS preview validation, crop toggle, partial failure display, and failed-only retry without blocking NFO", async () => {
        const scope = new LifecycleScope("scrape-artwork");
        const { movieNfo, movieArtwork } = createMockServices();
        const { nfoPlan, artworkPlan } = createReadyPlans("101", "ABC-123.mp4", {
            assets: [
                { kind: "poster", sourceUrl: "https://cdn.example.test/cover.jpg", suggestedCrop: "right-half", filenameStem: "ABC-123-poster" },
                { kind: "fanart", sourceUrl: "https://cdn.example.test/fanart.jpg", suggestedCrop: "none", filenameStem: "ABC-123-fanart" },
            ],
        });
        movieNfo.preparePlan.mockResolvedValue(nfoPlan);
        movieArtwork.preparePlan.mockResolvedValue(artworkPlan);
        movieNfo.uploadNfo.mockResolvedValue({
            record: { key: "nfo1", state: "success", message: "已核实上传完成" },
            filename: "ABC-123.nfo", folderId: "10", accountId: "1", size: 256, metadata: nfoPlan.metadata,
        });

        try {
            const view = create115ScrapeDialog({
                document, scope, movie: { carNum: "ABC-123" }, pageMetadata: {}, movieNfo, movieArtwork,
            });
            document.body.append(view.root);
            await vi.waitFor(() => expect(view.root.querySelector('[data-jhs-scrape-section="artwork"]').hidden).toBe(false));

            const posterCard = view.root.querySelector('[data-jhs-scrape-kind="poster"]');
            const fanartCard = view.root.querySelector('[data-jhs-scrape-kind="fanart"]');
            const posterImg = posterCard.querySelector("img");
            expect(posterImg.getAttribute("src")).toBe("https://cdn.example.test/cover.jpg");
            expect(posterImg.referrerPolicy).toBe("no-referrer");
            expect(posterCard.querySelector(".jhs-115-scrape__thumb-wrap").dataset.cropMode).toBe("right-half");

            const cropSelect = /** @type {HTMLSelectElement} */ (posterCard.querySelector("select.jhs-select-source"));
            expect(cropSelect.value).toBe("right-half");
            cropSelect.value = "none";
            cropSelect.dispatchEvent(new Event("change"));
            expect(posterCard.querySelector(".jhs-115-scrape__thumb-wrap").dataset.cropMode).toBe("none");
            cropSelect.value = "right-half";
            cropSelect.dispatchEvent(new Event("change"));

            // Upload NFO first to verify artwork partial failure never blocks or clears NFO status
            const nfoSection = view.root.querySelector('[data-jhs-scrape-section="nfo"]');
            const nfoUploadBtn = [...nfoSection.querySelectorAll("button")].find(b => b.textContent === "上传 NFO");
            nfoUploadBtn.click();
            await vi.waitFor(() => expect(nfoSection.textContent).toContain("已核实上传完成"));

            movieArtwork.uploadArtwork.mockResolvedValueOnce({
                accountId: "1",
                folderId: "10",
                videoFile: artworkPlan.videoFile,
                results: [
                    { kind: "poster", filename: "ABC-123-poster.jpg", ok: true, record: { state: "success", message: "已核实上传完成" } },
                    { kind: "fanart", filename: "ABC-123-fanart.jpg", ok: false, error: "图片下载失败" },
                ],
            });

            const artworkSection = view.root.querySelector('[data-jhs-scrape-section="artwork"]');
            const uploadArtworkBtn = [...artworkSection.querySelectorAll("button")].find(b => b.textContent === "上传所选图片");
            uploadArtworkBtn.click();

            await vi.waitFor(() => {
                expect(posterCard.textContent).toContain("成功");
                expect(fanartCard.textContent).toContain("图片下载失败");
            });
            expect(movieArtwork.uploadArtwork).toHaveBeenNthCalledWith(1, expect.objectContaining({
                selectedFileId: "101",
                items: [
                    { kind: "poster", sourceUrl: "https://cdn.example.test/cover.jpg", cropMode: "right-half" },
                    { kind: "fanart", sourceUrl: "https://cdn.example.test/fanart.jpg" },
                ],
            }));
            expect(posterCard.querySelector('input[type="checkbox"]').checked).toBe(false);
            expect(fanartCard.querySelector('input[type="checkbox"]').checked).toBe(true);
            expect(nfoSection.textContent).toContain("已核实上传完成");

            const retryFailedBtn = [...artworkSection.querySelectorAll("button")].find(b => b.textContent === "仅重传失败项");
            expect(retryFailedBtn.hidden).toBe(false);

            movieArtwork.uploadArtwork.mockResolvedValueOnce({
                accountId: "1",
                folderId: "10",
                videoFile: artworkPlan.videoFile,
                results: [
                    { kind: "fanart", filename: "ABC-123-fanart.jpg", ok: true, record: { state: "success", message: "已核实上传完成" } },
                ],
            });
            retryFailedBtn.click();
            await vi.waitFor(() => expect(fanartCard.textContent).toContain("已核实上传完成"));
            expect(movieArtwork.uploadArtwork).toHaveBeenNthCalledWith(2, expect.objectContaining({
                items: [{ kind: "fanart", sourceUrl: "https://cdn.example.test/fanart.jpg" }],
            }));
            expect(retryFailedBtn.hidden).toBe(true);
        } finally {
            scope.dispose();
        }
    });

    it("rejects insecure preview URLs and reconciles pre-existing pending artwork records", async () => {
        const scope = new LifecycleScope("scrape-security-pending");
        const { movieNfo, movieArtwork } = createMockServices();
        const { nfoPlan, artworkPlan } = createReadyPlans("101", "ABC-123.mp4", {
            assets: [
                { kind: "poster", sourceUrl: "http://insecure.example.test/poster.jpg", suggestedCrop: "none", filenameStem: "ABC-123-poster" },
                { kind: "fanart", sourceUrl: "https://cdn.example.test/fanart.jpg?token=secret", suggestedCrop: "none", filenameStem: "ABC-123-fanart" },
            ],
        });
        movieNfo.preparePlan.mockResolvedValue(nfoPlan);
        movieArtwork.preparePlan.mockResolvedValue(artworkPlan);
        const pendingPoster = { key: "art-1", kind: "poster", state: "pending", message: "远端待确认", filename: "ABC-123-poster.jpg", videoFileId: "101", accountId: "1", carNum: "ABC-123" };
        movieArtwork.listRecords.mockResolvedValue([pendingPoster]);
        movieArtwork.reconcileRecord.mockResolvedValue({ ...pendingPoster, state: "success", message: "已核实上传完成" });

        try {
            const view = create115ScrapeDialog({
                document, scope, movie: { carNum: "ABC-123" }, pageMetadata: {}, movieNfo, movieArtwork,
            });
            document.body.append(view.root);
            await vi.waitFor(() => expect(view.root.textContent).toContain("远端待确认"));

            expect(view.root.querySelectorAll("img")).toHaveLength(0);
            expect(view.root.textContent).toContain("图片链接未通过 HTTPS 安全校验");

            const reconcileBtn = [...view.root.querySelector('[data-jhs-scrape-kind="poster"]').querySelectorAll("button")].find(b => b.textContent === "重新核验");
            reconcileBtn.click();
            await vi.waitFor(() => expect(view.root.querySelector('[data-jhs-scrape-kind="poster"]').textContent).toContain("已核实上传完成"));
            expect(movieArtwork.reconcileRecord).toHaveBeenCalledWith(pendingPoster, expect.objectContaining({ scope: expect.any(LifecycleScope) }));
        } finally {
            scope.dispose();
        }
    });

    it("silently ignores late async responses after dialog scope disposal", async () => {
        const scope = new LifecycleScope("scrape-dispose");
        const { movieNfo, movieArtwork } = createMockServices();
        let resolvePrepare, resolveUpload;
        movieNfo.preparePlan.mockImplementationOnce(() => new Promise(resolve => { resolvePrepare = resolve; }));
        movieArtwork.preparePlan.mockResolvedValue(createReadyPlans().artworkPlan);
        const onError = vi.fn();

        const view = create115ScrapeDialog({
            document, scope, movie: { carNum: "ABC-123" }, pageMetadata: {}, movieNfo, movieArtwork, onError,
        });
        document.body.append(view.root);
        await vi.waitFor(() => expect(movieNfo.preparePlan).toHaveBeenCalledOnce());

        // Dispose during preparePlan
        scope.dispose();
        resolvePrepare(createReadyPlans().nfoPlan);
        await Promise.resolve();
        await Promise.resolve();
        expect(view.root.querySelector('[data-jhs-scrape-section="nfo"]').hidden).toBe(true);
        expect(onError).not.toHaveBeenCalled();

        // Dispose during uploadNfo
        const scope2 = new LifecycleScope("scrape-dispose-upload");
        const services2 = createMockServices();
        services2.movieNfo.preparePlan.mockResolvedValue(createReadyPlans().nfoPlan);
        services2.movieArtwork.preparePlan.mockResolvedValue(createReadyPlans().artworkPlan);
        services2.movieNfo.uploadNfo.mockImplementationOnce(() => new Promise(resolve => { resolveUpload = resolve; }));
        const view2 = create115ScrapeDialog({
            document, scope: scope2, movie: { carNum: "ABC-123" }, pageMetadata: {}, ...services2, onError,
        });
        document.body.append(view2.root);
        await vi.waitFor(() => expect(view2.root.querySelector('[data-jhs-scrape-section="nfo"]').hidden).toBe(false));
        const uploadBtn = [...view2.root.querySelector('[data-jhs-scrape-section="nfo"]').querySelectorAll("button")].find(b => b.textContent === "上传 NFO");
        uploadBtn.click();
        await vi.waitFor(() => expect(services2.movieNfo.uploadNfo).toHaveBeenCalledOnce());
        scope2.dispose();
        resolveUpload({ record: { state: "success", message: "late" }, filename: "ABC-123.nfo" });
        await Promise.resolve();
        await Promise.resolve();
        expect(view2.root.querySelector('[data-jhs-scrape-section="nfo"]').textContent).not.toContain("late");
        expect(onError).not.toHaveBeenCalled();
    });

    it("uses movieScrape.preparePreview once per round, passes expectedTarget on upload, locks target select during write, and supports independent retry", async () => {
        const scope = new LifecycleScope("scrape-unified-preview");
        const candidates = [
            { fileId: "101", name: "ABC-123-CD1.mp4", folderId: "10", accountId: "1", size: 1024 },
            { fileId: "102", name: "ABC-123-CD2.mp4", folderId: "10", accountId: "1", size: 2048 },
        ];
        const { movieNfo, movieArtwork } = createMockServices();
        const plans = createReadyPlans("101", "ABC-123-CD1.mp4", { candidates });
        const movieScrape = {
            preparePreview: vi.fn()
                .mockResolvedValueOnce({
                    nfoPlan: null,
                    artworkPlan: plans.artworkPlan,
                    nfoError: new Error("NFO 模板暂不可用"),
                    artworkError: null,
                }),
        };
        movieNfo.preparePlan.mockResolvedValueOnce(plans.nfoPlan);

        let resolveUpload;
        movieArtwork.uploadArtwork.mockImplementationOnce(() => new Promise(resolve => { resolveUpload = resolve; }));

        try {
            const view = create115ScrapeDialog({
                document, scope, movie: { carNum: "ABC-123" }, pageMetadata: { title: "页标题" },
                movieScrape, movieNfo, movieArtwork,
            });
            document.body.append(view.root);

            await vi.waitFor(() => {
                expect(view.root.querySelector('[data-jhs-scrape-section="nfo"]').hidden).toBe(false);
                expect(view.root.querySelector('[data-jhs-scrape-section="artwork"]').hidden).toBe(false);
            });
            expect(movieScrape.preparePreview).toHaveBeenCalledTimes(1);
            expect(movieNfo.preparePlan).not.toHaveBeenCalled();
            expect(movieArtwork.preparePlan).not.toHaveBeenCalled();
            expect(view.root.querySelector('[data-jhs-scrape-section="nfo"]').textContent).toContain("NFO 模板暂不可用");

            // Start artwork upload -> target select must be locked and expectedTarget sent
            const artworkSection = view.root.querySelector('[data-jhs-scrape-section="artwork"]');
            const uploadArtworkBtn = [...artworkSection.querySelectorAll("button")].find(b => b.textContent === "上传所选图片");
            uploadArtworkBtn.click();

            const targetSelect = /** @type {HTMLSelectElement} */ (view.root.querySelector('[data-jhs-scrape-section="target"] select.jhs-select-source'));
            expect(targetSelect.disabled).toBe(true);
            expect(movieArtwork.uploadArtwork).toHaveBeenCalledWith(expect.objectContaining({
                selectedFileId: "101",
                expectedTarget: { accountId: "1", fileId: "101", name: "ABC-123-CD1.mp4", folderId: "10" },
            }));

            resolveUpload({
                accountId: "1",
                folderId: "10",
                videoFile: plans.artworkPlan.videoFile,
                results: [
                    { kind: "poster", filename: "ABC-123-CD1-poster.jpg", ok: true, record: { state: "success", message: "完成" } },
                    { kind: "fanart", filename: "ABC-123-CD1-fanart.jpg", ok: true, record: { state: "success", message: "完成" } },
                ],
            });
            await vi.waitFor(() => expect(targetSelect.disabled).toBe(false));
            expect(artworkSection.textContent).toContain("完成");

            // Retry NFO independently without wiping artwork completion status
            const nfoRetryBtn = [...view.root.querySelector('[data-jhs-scrape-section="nfo"]').querySelectorAll("button")].find(b => b.textContent === "重试加载");
            nfoRetryBtn.click();
            await vi.waitFor(() => expect(view.root.querySelector('[data-jhs-scrape-section="nfo"]').textContent).toContain("ABC-123-CD1.nfo"));
            expect(movieNfo.preparePlan).toHaveBeenCalledTimes(1);
            expect(artworkSection.textContent).toContain("完成");
            expect(movieScrape.preparePreview).toHaveBeenCalledTimes(1);

            movieNfo.uploadNfo.mockResolvedValueOnce({
                record: { key: "nfo1", state: "success", message: "已上传" },
                filename: "ABC-123-CD1.nfo",
            });
            const nfoUploadBtn = [...view.root.querySelector('[data-jhs-scrape-section="nfo"]').querySelectorAll("button")].find(b => b.textContent === "上传 NFO");
            nfoUploadBtn.click();
            await vi.waitFor(() => expect(movieNfo.uploadNfo).toHaveBeenCalledWith(expect.objectContaining({
                selectedFileId: "101",
                expectedTarget: { accountId: "1", fileId: "101", name: "ABC-123-CD1.mp4", folderId: "10" },
            })));
        } finally {
            scope.dispose();
        }
    });

    it("stops when movieScrape returns mismatched NFO and artwork targets or throws on shared phase", async () => {
        const scope = new LifecycleScope("scrape-target-mismatch");
        const onError = vi.fn();
        const movieScrape = {
            preparePreview: vi.fn()
                .mockResolvedValueOnce({
                    nfoPlan: createReadyPlans("101", "ABC-123.mp4").nfoPlan,
                    artworkPlan: createReadyPlans("102", "ABC-123.mp4").artworkPlan,
                    nfoError: null,
                    artworkError: null,
                })
                .mockRejectedValueOnce(new Error("115 匹配结果不完整")),
        };
        try {
            const view = create115ScrapeDialog({ document, scope, movie: { carNum: "ABC-123" }, movieScrape, onError });
            document.body.append(view.root);
            await vi.waitFor(() => expect(view.root.textContent).toContain("目标视频不一致"));
            expect(view.root.querySelector('[data-jhs-scrape-section="nfo"]').hidden).toBe(true);
            expect(view.root.querySelector('[data-jhs-scrape-section="artwork"]').hidden).toBe(true);
            expect(onError).toHaveBeenCalledTimes(1);

            const retryBtn = view.root.querySelector('[data-jhs-scrape-section="target"] button');
            retryBtn.click();
            await vi.waitFor(() => expect(view.root.textContent).toContain("115 匹配结果不完整"));
            expect(onError).toHaveBeenCalledTimes(2);
        } finally {
            scope.dispose();
        }
    });

    it("treats dispatching records as 待核验, uses jhs-pill--wrap/danger, and handles broken preview images safely", async () => {
        const scope = new LifecycleScope("scrape-dispatching");
        const { movieNfo, movieArtwork } = createMockServices();
        const { nfoPlan, artworkPlan } = createReadyPlans("101", "ABC-123.mp4");
        movieNfo.preparePlan.mockResolvedValue(nfoPlan);
        movieArtwork.preparePlan.mockResolvedValue(artworkPlan);
        movieNfo.listRecords.mockResolvedValue([
            { key: "d1", state: "dispatching", message: "上传请求发送中", filename: "ABC-123.nfo", videoFileId: "101", accountId: "1", carNum: "ABC-123" },
        ]);
        try {
            const view = create115ScrapeDialog({
                document, scope, movie: { carNum: "ABC-123" }, pageMetadata: {}, movieNfo, movieArtwork,
            });
            document.body.append(view.root);
            await vi.waitFor(() => expect(view.root.querySelector('[data-jhs-scrape-section="nfo"]').textContent).toContain("待核验"));
            const nfoSection = view.root.querySelector('[data-jhs-scrape-section="nfo"]');
            expect([...nfoSection.querySelectorAll("button")].some(b => b.textContent === "重新核验")).toBe(true);
            expect([...nfoSection.querySelectorAll("button")].find(b => b.textContent === "上传 NFO").disabled).toBe(true);
            expect(view.root.querySelector(".jhs-115-scrape__banner .jhs-pill--wrap")).not.toBeNull();

            const img = view.root.querySelector('[data-jhs-scrape-kind="poster"] img');
            img.dispatchEvent(new Event("error"));
            expect(view.root.querySelector('[data-jhs-scrape-kind="poster"]').textContent).toContain("图片预览加载失败");
        } finally {
            scope.dispose();
        }
    });
});

describe("one115 match controller & manifest scrape integration", () => {
    it("mounts 整理刮削 button on detail match, extracts pageMetadata, and replaces/cleans scrapeScope", async () => {
        document.body.innerHTML = `
            <div class="video-detail">
                <h2 class="title"><span class="current-title">测试标题</span></h2>
                <div class="column-video-cover"><img class="video-cover" src="https://cdn.example.test/detail-cover.jpg" /></div>
                <div class="movie-panel-info">
                    <div class="panel-block"><strong>日期:</strong><span class="value">2024-06-01</span></div>
                    <div class="panel-block"><strong>時長:</strong><span class="value">115 分鐘</span></div>
                    <div class="panel-block"><strong>片商:</strong><span class="value">测试片商</span></div>
                    <div class="panel-block"><strong>類別:</strong><span class="value"><a href="#">剧情</a></span></div>
                </div>
            </div>
        `;
        const summary = document.querySelector(".movie-panel-info");
        const { movieNfo, movieArtwork } = createMockServices();
        movieNfo.preparePlan.mockResolvedValue(createReadyPlans().nfoPlan);
        movieArtwork.preparePlan.mockResolvedValue(createReadyPlans().artworkPlan);

        const settings = new EventTarget();
        settings.snapshot = () => ({ enable115Match: true, oneOneFiveConcurrency: 4, oneOneFiveCacheMinutes: 60 });
        const events = { on: () => () => {} };
        const host = Object.assign(new JavDbHostAdapter(document, new URL("https://javdb.com/v/abc")), {
            readMovieRef: () => ({ carNum: "ABC-123", url: "https://javdb.com/v/abc" }),
            readMovieInfo: () => ({ carNum: "ABC-123", title: "测试标题", actress: "演员A", actors: "", publishTime: "2024-06-01" }),
            readMovieActors: () => ({ actors: [{ name: "演员A", role: "actress" }] }),
            locateDetailSlots: () => ({ summary }),
        });
        const offline = {
            searchFiles: vi.fn(async () => [{ fileId: "101", name: "ABC-123.mp4", folderId: "10", accountId: "1", size: 1024 }]),
            getPlayUrl: () => "https://115.com/?file=101",
            getIntegrationHomeUrl: () => "https://115.com/",
        };
        const dialog = { open: vi.fn(() => 1), close: vi.fn() };
        const scope = new LifecycleScope("controller-scrape");
        const controller = new OneOneFiveMatchController({
            document, window, route: "detail", host, offline, movieNfo, movieArtwork,
            settings, events, dialog, ui: { jquery, getResponsiveArea: area => area },
            notifications: { error: vi.fn(), info: vi.fn(), ok: vi.fn(), debug: vi.fn() },
            scope, diagnostics: { recordError: vi.fn() },
        });

        try {
            controller.start();
            await vi.waitFor(() => {
                const buttons = [...summary.querySelectorAll("button")].map(b => b.textContent);
                expect(buttons).toContain("整理刮削");
            });

            const scrapeBtn = [...summary.querySelectorAll("button")].find(b => b.textContent === "整理刮削");
            scrapeBtn.click();
            expect(dialog.open).toHaveBeenCalledTimes(1);
            const firstScope = controller.scrapeScope;
            expect(firstScope).not.toBeNull();
            expect(firstScope.disposed).toBe(false);

            await vi.waitFor(() => expect(movieNfo.preparePlan).toHaveBeenCalledOnce());
            expect(movieNfo.preparePlan.mock.calls[0][0].pageMetadata).toMatchObject({
                title: "测试标题",
                releaseDate: "2024-06-01",
                durationMinutes: 115,
                actors: ["演员A"],
                studio: "测试片商",
                genres: ["剧情"],
                coverUrl: "https://cdn.example.test/detail-cover.jpg",
                providerId: "javdb",
            });

            // Re-opening disposes previous scrapeScope and opens a fresh one
            scrapeBtn.click();
            expect(firstScope.disposed).toBe(true);
            expect(controller.scrapeScope).not.toBe(firstScope);
            expect(controller.scrapeScope.disposed).toBe(false);
            expect(dialog.open).toHaveBeenCalledTimes(2);

            const secondScope = controller.scrapeScope;
            controller.dispose();
            expect(secondScope.disposed).toBe(true);
            expect(controller.scrapeScope).toBeNull();
        } finally {
            scope.dispose();
        }
    });

    it("activates one-one-five manifest with optional movieNfo/movieArtwork without injecting closed dialog styles", async () => {
        const registerStyle = vi.fn(() => () => {});
        const createContainer = (withScrapeServices) => {
            const container = new DependencyContainer()
                .register(PORT.host, { readMovieRef: () => null, locateDetailSlots: () => null })
                .register(PORT.style, { register: registerStyle })
                .register(SERVICE.dialog, { open: vi.fn(), close: vi.fn() })
                .register(SERVICE.settings, Object.assign(new EventTarget(), { snapshot: () => ({ enable115Match: false }) }))
                .register(SERVICE.events, { on: () => () => {} })
                .register(SERVICE.offline, { api: {}, match: { clear: vi.fn() } })
                .register(SERVICE.notifications, { debug: vi.fn() })
                .register(SERVICE.domUi, { jquery, getResponsiveArea: area => area });
            if (withScrapeServices) {
                container.register(SERVICE.movieNfo, createMockServices().movieNfo);
                container.register(SERVICE.movieArtwork, createMockServices().movieArtwork);
            }
            return container;
        };

        for (const withScrapeServices of [false, true]) {
            const runtime = new FeatureRuntime({
                container: createContainer(withScrapeServices),
                commands: new CommandRegistry(),
                diagnostics: new DiagnosticsService(),
                site: "javdb",
                route: "detail",
            });
            runtime.register(oneOneFiveManifest);
            const activation = await runtime.activate("one-one-five");
            expect(activation.enabledContributions).toEqual(["external-bridge.115-match"]);
            expect(registerStyle).toHaveBeenCalledWith("jhs-115-match", expect.stringContaining(".jhs-115-list-match"));
            expect(registerStyle).not.toHaveBeenCalledWith("jhs-115-scrape-dialog", expect.any(String));
            activation.dispose();
        }
    });

    it("forwards movieScrape from container through one-one-five manifest and controller", async () => {
        const movieScrape = { preparePreview: vi.fn(async () => ({ nfoPlan: createReadyPlans().nfoPlan, artworkPlan: null, nfoError: null, artworkError: null })) };
        const releaseStyle = vi.fn();
        const registerStyle = vi.fn(() => releaseStyle);
        const summary = document.createElement("div");
        summary.className = "movie-panel-info";
        document.body.append(summary);
        const dialog = { open: vi.fn(() => 1), close: vi.fn() };
        const settings = Object.assign(new EventTarget(), { snapshot: () => ({ enable115Match: true, oneOneFiveConcurrency: 4, oneOneFiveCacheMinutes: 60 }) });
        const container = new DependencyContainer()
            .register(PORT.host, {
                site: "javdb",
                readMovieRef: () => ({ carNum: "ABC-123" }),
                locateDetailSlots: () => ({ summary }),
            })
            .register(PORT.style, { register: registerStyle })
            .register(SERVICE.dialog, dialog)
            .register(SERVICE.settings, settings)
            .register(SERVICE.events, { on: () => () => {} })
            .register(SERVICE.offline, {
                api: { getPlayUrl: () => "https://115.com/?file=101", getIntegrationHomeUrl: () => "https://115.com/" },
                match: { matchMovie: vi.fn(async () => ({ complete: true, matches: [{ fileId: "101", name: "ABC-123.mp4", folderId: "10", accountId: "1", size: 1024 }] })), clear: vi.fn() },
            })
            .register(SERVICE.notifications, { debug: vi.fn(), error: vi.fn(), info: vi.fn(), ok: vi.fn() })
            .register(SERVICE.domUi, { jquery, getResponsiveArea: area => area })
            .register(SERVICE.movieScrape, movieScrape);

        const runtime = new FeatureRuntime({
            container,
            commands: new CommandRegistry(),
            diagnostics: new DiagnosticsService(),
            site: "javdb",
            route: "detail",
        });
        runtime.register(oneOneFiveManifest);
        const activation = await runtime.activate("one-one-five");
        try {
            await vi.waitFor(() => {
                const buttons = [...summary.querySelectorAll("button")].map(b => b.textContent);
                expect(buttons).toContain("整理刮削");
            });
            const scrapeBtn = [...summary.querySelectorAll("button")].find(b => b.textContent === "整理刮削");
            scrapeBtn.click();
            expect(registerStyle).toHaveBeenCalledWith("jhs-115-scrape-dialog", ONE115_SCRAPE_STYLES);
            await vi.waitFor(() => expect(movieScrape.preparePreview).toHaveBeenCalledTimes(1));
        } finally {
            activation.dispose();
        }
        expect(releaseStyle).toHaveBeenCalledTimes(2);
    });
});
