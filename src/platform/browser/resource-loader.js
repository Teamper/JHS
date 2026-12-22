// @ts-check

/** @param {string} url @param {Document} [doc] */
export function importResource(url, doc = document) {
    insertResource(url, doc, existingResources(doc));
}

/** @param {Document} doc */
function existingResources(doc) {
    const urls = new Set();
    for (const node of doc.head.querySelectorAll("link[href], script[src]")) {
        urls.add("href" in node ? node.href : /** @type {HTMLScriptElement} */ (node).src);
    }
    return urls;
}

/** @param {string} url @param {Document} doc @param {Set<string>} urls */
function insertResource(url, doc, urls) {
    const destination = new URL(url, doc.baseURI).href;
    if (urls.has(destination)) return;
    urls.add(destination);
    if (url.includes("css")) {
        const style = doc.createElement("link");
        style.rel = "stylesheet";
        style.href = destination;
        doc.head.appendChild(style);
    } else {
        const script = doc.createElement("script");
        script.type = "text/javascript";
        script.src = destination;
        doc.head.appendChild(script);
    }
}

export function importVendorStyles(doc = document) {
    const urls = existingResources(doc);
    for (const url of [
        "https://cdn.jsdelivr.net/npm/layui-layer@1.0.9/layer.min.css",
        "https://cdn.jsdelivr.net/npm/toastify-js@1.12.0/src/toastify.min.css",
        "https://cdn.jsdelivr.net/npm/viewerjs@1.11.1/dist/viewer.min.css",
        "https://cdn.jsdelivr.net/npm/tabulator-tables@6.3.1/dist/css/tabulator_semanticui.min.css",
    ]) insertResource(url, doc, urls);
}
