// @ts-check

/** Open list cards through the explicit UI capability while preserving 6.5.1 dialog semantics. */
export class ListNavigationController {
    /** @param {{hostAdapter: any, list: any, ui: any}} options */
    constructor(options) {
        this.hostAdapter = options.hostAdapter;
        this.list = options.list;
        this.ui = options.ui;
        this.disposed = false;
    }

    /** @param {any} item @param {{event?: MouseEvent | null, autoplay?: boolean, newTab?: boolean, step?: object}} [options] */
    openMovieDetail(item, { event = null, autoplay = false, newTab = false, step } = {}) {
        if (this.disposed || !this.ui?.openPage || !this.list?.findCarNumAndHref) return false;
        const card = item?.jquery ? item : this.ui.jquery(item);
        const found = this.list.findCarNumAndHref(card);
        const carNum = found?.carNum || "";
        const aHref = found?.aHref || "";
        if (!aHref || carNum.includes("FC2-")) return false;
        const shouldOpenTab = newTab || Boolean(event && (event.ctrlKey || event.metaKey || event.button === 1));
        const destination = new URL(aHref, this.hostAdapter.location.origin);
        if (autoplay) destination.searchParams.set("autoPlay", "1");
        const navigation = { event, newTab: shouldOpenTab, ...(step ? { step } : {}), ...(this.list.refreshCarNums ? {
            onClose: () => !this.disposed && this.list.refreshCarNums([carNum]),
        } : {}) };
        event?.preventDefault?.();
        event?.stopPropagation?.();
        const result = this.ui.openPage(destination.href, carNum, true, navigation);
        return result === false ? false : (result ?? true);
    }

    dispose() { this.disposed = true; }
}
