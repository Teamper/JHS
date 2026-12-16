// @ts-check

import { JavDbWebReviewService } from "./javdb-web-review-service.js";

export class AccountService {
    /** @param {import("../app/integration-registry.js").IntegrationRegistry} integrations @param {import("./javdb-list-service.js").JavDbListService} [javdbLists] */
    constructor(integrations, javdbLists) {
        this.webReview = javdbLists ? new JavDbWebReviewService({ integrations, lists: javdbLists }) : null;
    }
}
