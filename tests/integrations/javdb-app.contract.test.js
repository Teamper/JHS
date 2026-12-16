import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createJavDbAppCatalog } from "../../src/integrations/javdb-app/catalog.js";
import { createJavDbAppLibrary } from "../../src/integrations/javdb-app/library.js";
import { createJavDbAppMovies } from "../../src/integrations/javdb-app/movies.js";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/integrations/javdb-app/business.json", import.meta.url), "utf8"));

function setup(reply = () => fixture) {
    const calls = [];
    const client = { async request(path, params, options) {
        calls.push({ path, params, ...options });
        return reply(path, params, options);
    } };
    return { calls, catalog: createJavDbAppCatalog(client), library: createJavDbAppLibrary(client), movies: createJavDbAppMovies(client) };
}

test("public tabs retain counts, raw text, page metadata and scope", async () => {
    const scope = {};
    const { catalog, calls } = setup();
    const lists = await catalog.listRelated("M1", { scope, page: 2, limit: 1 });
    assert.deepEqual(lists[0], { id: "L1", name: "示例清单", movieCount: 3, viewCount: 0, collectionCount: 5, createdAt: "2025-01-01" });
    assert.equal(lists.hasNext, true);
    assert.deepEqual(calls[0].params, { movie_id: "M1", page: 2, limit: 1 });
    const reviews = await catalog.listReviews("M1", { scope, limit: 2 });
    assert.equal(reviews.length, 1);
    assert.equal(reviews.hasNext, true);
    assert.deepEqual(reviews[0], { id: "42", author: "读者", content: "<b>原文</b>", score: 3, likes: 4, createdAt: "2025-01-02" });
    assert.ok(calls.every(call => !call.auth && call.scope === scope));
    assert.equal((await setup(() => ({ ...fixture, has_next: false })).catalog.listRelated("M1", { limit: 1 })).hasNext, false);
});

test("entity details and filmographies use public routes and typed filters", async () => {
    for (const [kind, letter] of Object.entries({ list: "l", series: "s", maker: "m", actor: "a" })) {
        const { catalog, calls } = setup(path => path.endsWith("/tags") ? fixture : { [kind]: { id: "X", name: "标题", description: "简介" } });
        const result = await catalog.browse({ kind, id: "X", page: 2 });
        assert.equal(result.title, "标题");
        assert.equal(result.description, "简介");
        assert.equal(result.items[1].number, "ABC-123");
        assert.equal(calls[0].path, "/v1/" + (kind === "series" ? kind : kind + "s") + "/X");
        assert.equal(calls[1].params.filter_by, "0:" + letter + ":X");
        assert.equal(calls[1].params.page, 2);
        assert.ok(calls.every(call => !call.auth));
    }
});

test("authenticated browse routes select the right dimension", async () => {
    for (const [kind, path, type = "movie", params = {}] of [
        ["search", "/v2/search", "movie", { type: "movie", q: "词" }],
        ["listSearch", "/v2/search", "list", { type: "list" }],
        ["actorSearch", "/v2/search", "actor", { type: "actor" }],
        ["top250", "/v1/movies/top", "movie", { type: "year", type_value: "2024" }],
        ["moviesRanking", "/v1/rankings", "movie", { period: "monthly" }],
        ["actorsRanking", "/v1/rankings/actors", "actor", { type: "monthly" }],
        ["playback", "/v1/rankings/playback", "movie", { period: "monthly" }],
        ["myLists", "/v1/lists", "list"], ["collectedActors", "/v1/users/collected_actors", "actor"],
        ["recent", "/v1/users/recent_viewed"], ["want", "/v2/users/review_movies", "movie", { status: "want_watch" }],
        ["watched", "/v2/users/review_movies", "movie", { status: "watched" }],
        ["tags", "/v1/movies/tags", "movie", { filter_by: "0:t::T:2024::" }],
    ]) {
        const { catalog, calls } = setup();
        const result = await catalog.browse({ kind, keyword: "词", period: "monthly", year: 2024, id: "T" });
        assert.equal(result.items[0].kind, type);
        assert.equal(calls[0].path, path);
        assert.equal(calls[0].auth, true);
        for (const [key, value] of Object.entries(params)) assert.equal(calls[0].params[key], value);
    }
});

test("membership and state writes are single attempts, unmark uses own review", async () => {
    const { library, calls } = setup();
    assert.deepEqual(await library.memberships("M1"), [{ id: "L1", name: "示例清单", checked: true }]);
    for (const checked of [true, false]) await library.setMembership({ movieId: "M1", listId: "L1", checked });
    assert.deepEqual(calls.slice(1).map(c => c.params.name), ["add", "remove"]);
    await library.setState({ movieId: "M1", status: "want", checked: true });
    assert.equal(calls.at(-1).params.status, "want_watch");
    await library.setState({ movieId: "M1", status: "want", checked: false });
    assert.equal(calls.at(-1).path, "/v4/movies/M1");
    await library.setState({ movieId: "M1", status: "watched", checked: false });
    assert.equal(calls.at(-1).path, "/v1/movies/M1/reviews/21");
    assert.deepEqual(calls.filter(c => c.method).map(c => c.method), ["POST", "POST", "POST", "DELETE"]);
    assert.ok(calls.every(c => c.auth));
    const failure = setup(() => { throw new Error("timeout"); });
    await assert.rejects(failure.library.setMembership({ movieId: "M1", listId: "L1", checked: true }), /timeout/);
    assert.equal(failure.calls.length, 1);
});

test("tag taxonomy leads to the filtered movie page", async () => {
    const { catalog, calls } = setup(path => path === "/v2/tags" ?
        { tags: [{ category: "题材", tags: [{ id: 19, name: "示例" }] }] } : fixture);
    const tags = await catalog.browse({ kind: "tags" });
    assert.equal(tags.items[0].subtitle, "题材");
    await catalog.browse(tags.items[0]);
    assert.equal(calls[1].params.filter_by, "0:t::19:::");
});

test("movie fallback checks identity, filters images and deduplicates magnets", async () => {
    const { movies, calls } = setup();
    const ref = await movies.resolveMovie({ carNum: "ABC-123" });
    assert.deepEqual(ref, { movieId: "M1", providerId: "javdb", carNum: "ABC-123" });
    const detail = await movies.getDetail(ref);
    assert.equal(detail.coverUrl, null);
    assert.deepEqual(detail.imageUrls, ["https://example.test/image"]);
    assert.equal(detail.score, 4.1);
    assert.deepEqual(detail.actors, [{ id: "A1", name: "演员", gender: 0 }]);
    const magnets = await movies.listMagnets(ref);
    assert.equal(magnets.length, 1);
    assert.equal(magnets[0].sizeMb, 1024);
    assert.equal(magnets[0].hasSubtitleTag, true);
    assert.ok(calls.every(c => c.auth));
    await assert.rejects(movies.listMagnets({ ...ref, carNum: "ABC-124" }), { code: "INVALID_RESPONSE" });
    assert.equal(calls.at(-1).path, "/v4/movies/M1");
});
