// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ExtensionMovieDrawer } from "../src/app/extension/movie-drawer.js";

const carNum = "ABC-123";
const emby = { id: "home", name: "家庭媒体库", type: "emby", enabled: true };
const jellyfin = { id: "nas", name: "NAS", type: "jellyfin", enabled: true };

let drawer, container, mediaLibrary;

beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    mediaLibrary = {
        enabled: () => true,
        listConnections: () => [emby, jellyfin],
        peek: vi.fn(() => ({ status: "unknown", servers: [], hits: [] })),
        queryMovie: vi.fn(),
    };
    drawer = new ExtensionMovieDrawer({
        container,
        client: { call: async () => null },
        context: {
            services: {
                mediaLibrary,
                settings: { snapshot: () => ({}) },
                movie: { externalSiteOrigin: () => null, resolve: async () => null },
                screenshot: { resolve: async () => [] },
            },
        },
    });
});

afterEach(() => {
    drawer.close();
    container.remove();
});

function pills() {
    return [...container.querySelectorAll(".jhs-ext-drawer__media-row .jhs-media-pill")];
}

function hit(server, url, name = carNum, path = "") {
    return { serverId: server.id, serverName: server.name, serverType: server.type, url, name, path };
}

it("renders branded placeholders from peek and updates the pills after the query", async () => {
    const movie = hit(emby, "https://emby.example/web/index.html#!/item?id=1", "影片 <片名>", "/movies/ABC-123.mp4");
    let resolveQuery;
    mediaLibrary.queryMovie.mockReturnValue(new Promise(resolve => { resolveQuery = resolve; }));

    await drawer.open(carNum);
    expect(mediaLibrary.peek).toHaveBeenCalledWith(carNum);
    expect(pills().map(pill => [pill.dataset.mediaBrand, pill.dataset.mediaStatus, pill.textContent])).toEqual([
        ["emby", "unknown", "Emby 待查询"],
        ["jellyfin", "unknown", "Jellyfin 待查询"],
    ]);
    expect(pills().map(pill => pill.querySelector("svg")?.dataset.mediaBrand)).toEqual(["emby", "jellyfin"]);

    resolveQuery({
        status: "present",
        servers: [
            { ...emby, status: "present" },
            { ...jellyfin, status: "absent" },
        ],
        hits: [movie],
    });

    await vi.waitFor(() => expect(pills()[0].dataset.mediaStatus).toBe("present"));
    const [present, absent] = pills();
    expect(present.tagName).toBe("A");
    expect(present.href).toBe(movie.url);
    expect(present.target).toBe("_blank");
    expect(present.rel).toBe("noopener noreferrer");
    expect(present.title).toBe(`${movie.name}\n${movie.path}`);
    expect(present.textContent).toBe("Emby 已入库");
    expect(present.querySelector('svg[data-media-brand="emby"] path')).not.toBeNull();
    expect(absent.tagName).toBe("SPAN");
    expect(absent.dataset.mediaStatus).toBe("absent");
    expect(absent.textContent).toBe("Jellyfin 未入库");
    expect(absent.querySelectorAll('svg[data-media-brand="jellyfin"] path')).toHaveLength(2);
});

it("renders server names and errors as literal text", async () => {
    const name = '<img src="example" /> & 家庭';
    const error = '<strong>请求失败</strong> & "重试"';
    mediaLibrary.queryMovie.mockResolvedValue({
        status: "unknown",
        servers: [
            { ...emby, name, status: "error", error },
            { id: "backup", name: "备用", type: "emby", status: "absent" },
        ],
        hits: [],
    });

    await drawer.open(carNum);
    await vi.waitFor(() => expect(pills()[0].dataset.mediaStatus).toBe("error"));
    const [failed] = pills();
    expect(failed.tagName).toBe("SPAN");
    expect(failed.dataset.mediaBrand).toBe("emby");
    expect(failed.textContent).toBe(`${name} 查询失败`);
    expect(failed.title).toBe(`${name} · ${error}`);
    expect(failed.querySelector("img, strong")).toBeNull();
});

it("renders cached hits without server entries and only links the first three safe URLs per server", async () => {
    const safeUrls = ["http://nas.example/1", "https://nas.example/2", "https://nas.example/3", "https://nas.example/4"];
    mediaLibrary.peek.mockReturnValue({
        hits: [
            hit(jellyfin, "java\tscript:alert(1)"),
            hit(jellyfin, "/relative"),
            ...safeUrls.map(url => hit(jellyfin, url)),
            hit(emby, "javascript:alert(1)"),
        ],
    });
    mediaLibrary.queryMovie.mockReturnValue(new Promise(() => {}));

    await drawer.open(carNum);
    const links = pills().filter(pill => pill.tagName === "A");
    expect(links.map(link => link.href)).toEqual(safeUrls.slice(0, 3));
    expect(links.every(link => link.dataset.mediaBrand === "jellyfin" && link.dataset.mediaStatus === "present")).toBe(true);
    expect(links[0].querySelector('svg[data-media-brand="jellyfin"]')).not.toBeNull();
    expect(pills().at(-1)).toMatchObject({ tagName: "SPAN", textContent: "Emby 已入库" });
});

it("shows loading pills for enabled connections when peek is unavailable", async () => {
    delete mediaLibrary.peek;
    mediaLibrary.listConnections = () => [emby, { ...jellyfin, enabled: false }];
    mediaLibrary.queryMovie.mockReturnValue(new Promise(() => {}));

    await drawer.open(carNum);
    expect(pills().map(pill => [pill.dataset.mediaBrand, pill.dataset.mediaStatus, pill.textContent])).toEqual([
        ["emby", "loading", "Emby 查询中"],
    ]);
});
