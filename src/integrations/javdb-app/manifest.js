// @ts-check
import { defineIntegration } from "../../contracts/manifests.js";
import { SERVICE } from "../../contracts/tokens.js";
import { createJavDbAppClient } from "./client.js";
import { createJavDbAppCatalog } from "./catalog.js";
import { createJavDbAppLibrary } from "./library.js";
import { createJavDbAppMovies } from "./movies.js";

export default defineIntegration({
    id: "javdb-app", trustClass: "builtin-public", hosts: ["jdforrepam.com"],
    capabilities: ["app.session", "app.catalog", "app.library", "app.movies"],
    requires: [SERVICE.http, SERVICE.javdbAppCredential],
    createClient: (/** @type {any} */ deps) => createJavDbAppClient({
        http: deps[SERVICE.http], credential: deps[SERVICE.javdbAppCredential],
    }),
    createAdapter: (/** @type {any} */ client) => Object.freeze({
        contracts: ["JavDbAppSession", "JavDbAppCatalog", "JavDbAppLibrary", "MovieDetail"],
        session: client, ...createJavDbAppCatalog(client),
        library: createJavDbAppLibrary(client), movies: createJavDbAppMovies(client),
    }),
    createHostAdapter: null, cachePolicy: "none", quality: "silver",
});
