/** Absolute project limits; historical bundle metadata never determines the ceiling. */
export function validateBundleBudget(bundle) {
    if (typeof bundle?.reason !== "string" || !bundle.reason.trim()) {
        throw new Error("Bundle budget changes require a non-empty reason");
    }
    for (const key of ["softLimitBytes", "hardLimitBytes"]) {
        if (!Number.isSafeInteger(bundle[key]) || bundle[key] <= 0) {
            throw new Error(`Bundle budget ${key} must be a positive safe integer`);
        }
    }
    if (bundle.reviewBytes !== undefined && (!Number.isSafeInteger(bundle.reviewBytes)
        || bundle.reviewBytes <= bundle.softLimitBytes || bundle.reviewBytes >= bundle.hardLimitBytes)) {
        throw new Error("Bundle reviewBytes must fall between soft and hard limits");
    }
    if (bundle.growthWarningBytes !== undefined && (!Number.isSafeInteger(bundle.growthWarningBytes) || bundle.growthWarningBytes <= 0)) {
        throw new Error("Bundle growthWarningBytes must be a positive safe integer");
    }
    if (bundle.softLimitBytes >= bundle.hardLimitBytes) {
        throw new Error("Bundle budget softLimitBytes must be less than hardLimitBytes");
    }
}

export function evaluateBundleBudget(sizeBytes, bundle) {
    validateBundleBudget(bundle);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
        throw new Error("Bundle budget artifact size must be a non-negative safe integer");
    }
    const { softLimitBytes, hardLimitBytes } = bundle;
    return {
        sizeBytes, softLimitBytes, hardLimitBytes,
        status: sizeBytes > hardLimitBytes ? "exceeded" : sizeBytes > softLimitBytes ? "warning" : "ok",
        review: bundle.reviewBytes !== undefined && sizeBytes >= bundle.reviewBytes,
        remainingSoftBytes: softLimitBytes - sizeBytes,
        remainingHardBytes: hardLimitBytes - sizeBytes,
    };
}

export function formatBundleBudget(label, result) {
    return `Bundle budget ${result.status}: ${label} ${result.sizeBytes} bytes; soft ${result.softLimitBytes}, hard ${result.hardLimitBytes} bytes; remaining soft ${result.remainingSoftBytes} bytes, remaining hard ${result.remainingHardBytes} bytes`;
}

/** Run before writing a distributable artifact. Analysis-only builds can still report overages. */
export function checkArtifactBudget(label, sizeBytes, bundle, previousBytes) {
    const result = evaluateBundleBudget(sizeBytes, bundle);
    const message = formatBundleBudget(label, result);
    if (result.status === "exceeded") throw new Error(message);
    const growth = previousBytes === undefined ? 0 : sizeBytes - previousBytes;
    const increased = bundle.growthWarningBytes !== undefined && growth > bundle.growthWarningBytes;
    if (result.status === "warning" || increased) {
        const prefix = process.env.GITHUB_ACTIONS === "true" ? "::warning::" : "";
        const reason = result.review ? "review module costs" : "explain growth";
        console.warn(prefix + message + (increased ? `; growth +${growth} bytes` : "") + `; ${reason} and attach npm run analyze:bundle output`);
    } else {
        console.log(message);
    }
    return result;
}
