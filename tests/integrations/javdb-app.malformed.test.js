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

test("never delete an existing review when cancelling a library mark", async () => {
    const { library, calls } = setup(() => ({ movie: { id: "M1", review: { id: 26, status: "watched", content: "原有评论" } } }));
    await assert.rejects(library.setState({ movieId: "M1", status: "watched", checked: false }), { code: "UNSUPPORTED" });
    assert.equal(calls.some(call => call.method === "DELETE"), false);
});

test("reject invalid requests before transport and malformed responses before display", async () => {
    const { catalog, library, movies, calls } = setup();
    await assert.rejects(catalog.browse({ kind: "list", id: "../bad" }));
    await assert.rejects(catalog.listReviews("a/b"));
    await assert.rejects(movies.getDetail({}));
    await assert.rejects(library.setMembership({ movieId: "A", listId: "x?", checked: true }));
    await assert.rejects(library.setState({ movieId: "A", status: "bad", checked: false }));
    assert.equal(calls.length, 0);
    await assert.rejects(setup(() => ({})).catalog.listRelated("M1"), { code: "PARSE_ERROR" });
});
