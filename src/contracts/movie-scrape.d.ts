export interface PlanInput {
    movie: { carNum: string, stateEligibility?: unknown, detailUrl?: string, url?: string, preferredSource?: string };
    pageMetadata?: Record<string, any>;
    selectedFileId?: string;
    scope?: { assertActive(): void };
    expectedTarget?: Readonly<{ accountId: string, fileId: string, name: string, folderId: string }>;
}

type Video = Readonly<import("../core/movie-nfo-builder.js").Video>;
type Matches = { accountId: string, candidates: readonly Video[] };
export type Selection = Readonly<Matches & { status: "needs-selection", reason: string }>;
export type Ready = Readonly<Matches & {
    status: "ready", videoFile: Video, folderId: string, filename: string,
    metadata: import("../core/movie-nfo-builder.js").MovieMetadata
}>;
