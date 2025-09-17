import { Context, Effect, Layer, Ref, Deferred } from "effect";
import { ArticleError, DeduplicationError } from "./errors";
import { PerformanceMetrics } from "./performance-metrics";
import type { ArticleLoadResponse } from "./article-loader";

/**
 * Status of a request in the deduplication system
 */
export interface RequestStatus {
    /** Article identifier */
    readonly articleId: string;
    /** Current status */
    readonly status: "pending" | "in-progress" | "completed" | "failed" | "cancelled";
    /** Number of concurrent requesters */
    readonly requestCount: number;
    /** Timestamp when request was created */
    readonly createdAt: number;
    /** Timestamp when request was last accessed */
    readonly lastAccessedAt: number;
}

/**
 * Internal request entry for tracking shared promises
 */
interface RequestEntry {
    /** Deferred promise that resolves when the request completes */
    readonly deferred: Deferred.Deferred<ArticleLoadResponse, ArticleError>;
    /** Current status of the request */
    readonly status: Ref.Ref<RequestStatus>;
}

/**
 * Service interface for request deduplication
 */
export interface RequestDeduplicationService {
    /**
     * Get or create a request for the given article ID.
     * If a request is already in progress, returns the existing promise.
     * Otherwise, creates a new request using the provided fetcher function.
     */
    readonly getOrCreateRequest: (
        articleId: string,
        fetcher: () => Effect.Effect<ArticleLoadResponse, ArticleError>
    ) => Effect.Effect<ArticleLoadResponse, ArticleError | DeduplicationError, PerformanceMetrics>;

    /**
     * Check if a request is currently in progress for the given article ID
     */
    readonly isRequestInProgress: (
        articleId: string
    ) => Effect.Effect<boolean, never>;

    /**
     * Cancel an ongoing request for the given article ID
     */
    readonly cancelRequest: (
        articleId: string
    ) => Effect.Effect<void, never, PerformanceMetrics>;

    /**
     * Get the current status of a request
     */
    readonly getRequestStatus: (
        articleId: string
    ) => Effect.Effect<RequestStatus | null, never>;

    /**
     * Clean up completed or failed requests older than the specified age
     */
    readonly cleanupOldRequests: (
        maxAgeMs: number
    ) => Effect.Effect<number, never>;

    /**
     * Get statistics about current requests
     */
    readonly getStats: () => Effect.Effect<{
        readonly totalRequests: number;
        readonly activeRequests: number;
        readonly completedRequests: number;
        readonly failedRequests: number;
        readonly cancelledRequests: number;
    }, never>;
}

/**
 * Create the service tag
 */
export class RequestDeduplication extends Context.Tag("RequestDeduplication")<
    RequestDeduplication,
    RequestDeduplicationService
>() { }

/**
 * Implementation of RequestDeduplicationService
 */
const makeRequestDeduplicationService = (): Effect.Effect<RequestDeduplicationService, never> =>
    Effect.gen(function* () {
        // Map to store active requests by article ID
        const activeRequests = yield* Ref.make(new Map<string, RequestEntry>());

        const createRequestStatus = (articleId: string, requestCount: number = 1): RequestStatus => ({
            articleId,
            status: "pending",
            requestCount,
            createdAt: Date.now(),
            lastAccessedAt: Date.now(),
        });

        const updateRequestStatus = (
            statusRef: Ref.Ref<RequestStatus>,
            updates: Partial<Omit<RequestStatus, "articleId" | "createdAt">>
        ): Effect.Effect<void, never> =>
            Ref.update(statusRef, (current) => ({
                ...current,
                ...updates,
                lastAccessedAt: Date.now(),
            }));

        const removeRequest = (articleId: string): Effect.Effect<void, never> =>
            Ref.update(activeRequests, (requests) => {
                const newRequests = new Map(requests);
                newRequests.delete(articleId);
                return newRequests;
            });

        return {
            getOrCreateRequest: (articleId: string, fetcher: () => Effect.Effect<ArticleLoadResponse, ArticleError>) =>
                Effect.gen(function* () {
                    const performanceMetrics = yield* PerformanceMetrics;
                    const requests = yield* Ref.get(activeRequests);
                    const existingRequest = requests.get(articleId);

                    if (existingRequest) {
                        // Request already exists, increment request count and return existing promise
                        yield* updateRequestStatus(existingRequest.status, {
                            requestCount: (yield* Ref.get(existingRequest.status)).requestCount + 1,
                        });

                        // Record deduplication event
                        yield* performanceMetrics.recordEvent({
                            type: "request_deduplicated",
                            articleId,
                            timestamp: Date.now(),
                        });

                        yield* Effect.logInfo(`Joining existing request for article: ${articleId}`);

                        // Wait for the existing request to complete
                        return yield* Deferred.await(existingRequest.deferred);
                    }

                    // Create new request
                    const deferred = yield* Deferred.make<ArticleLoadResponse, ArticleError>();
                    const statusRef = yield* Ref.make(createRequestStatus(articleId));

                    const requestEntry: RequestEntry = {
                        deferred,
                        status: statusRef,
                    };

                    // Add to active requests
                    yield* Ref.update(activeRequests, (requests) => {
                        const newRequests = new Map(requests);
                        newRequests.set(articleId, requestEntry);
                        return newRequests;
                    });

                    yield* Effect.logInfo(`Created new request for article: ${articleId}`);

                    // Start the fetch operation in the background
                    yield* Effect.fork(
                        Effect.gen(function* () {
                            yield* updateRequestStatus(statusRef, { status: "in-progress" });

                            const result = yield* fetcher().pipe(
                                Effect.tap((result) =>
                                    Effect.gen(function* () {
                                        yield* updateRequestStatus(statusRef, { status: "completed" });
                                        yield* Deferred.succeed(deferred, result);
                                        yield* Effect.logInfo(`Request completed successfully for article: ${articleId}`);
                                    })
                                ),
                                Effect.catchAll((error) =>
                                    Effect.gen(function* () {
                                        const articleError = error._tag === "ArticleError"
                                            ? error
                                            : new ArticleError({
                                                url: articleId,
                                                step: "fetch",
                                                message: "Unknown error occurred",
                                            });

                                        yield* updateRequestStatus(statusRef, { status: "failed" });
                                        yield* Deferred.fail(deferred, articleError);
                                        yield* Effect.logError(`Request failed for article: ${articleId} - ${articleError.message}`);
                                        return yield* Effect.fail(articleError);
                                    })
                                )
                            );

                            return result;
                        })
                    );

                    // Wait for the request to complete
                    return yield* Deferred.await(deferred);
                }).pipe(
                    Effect.catchAll((error) => {
                        if (error._tag === "ArticleError") {
                            return Effect.fail(error);
                        }
                        return Effect.fail(
                            new ArticleError({
                                url: articleId,
                                step: "deduplication",
                                message: `Failed to get or create request: ${error}`,
                            })
                        );
                    })
                ),

            isRequestInProgress: (articleId: string) =>
                Effect.gen(function* () {
                    const requests = yield* Ref.get(activeRequests);
                    const request = requests.get(articleId);

                    if (!request) {
                        return false;
                    }

                    const status = yield* Ref.get(request.status);
                    return status.status === "pending" || status.status === "in-progress";
                }),

            cancelRequest: (articleId: string) =>
                Effect.gen(function* () {
                    const performanceMetrics = yield* PerformanceMetrics;
                    const requests = yield* Ref.get(activeRequests);
                    const request = requests.get(articleId);

                    if (!request) {
                        yield* Effect.logWarning(`No active request found to cancel for article: ${articleId}`);
                        return;
                    }

                    // Record cancellation event
                    yield* performanceMetrics.recordEvent({
                        type: "request_cancelled",
                        articleId,
                        timestamp: Date.now(),
                    });

                    // Update status to cancelled
                    yield* updateRequestStatus(request.status, { status: "cancelled" });

                    // Fail the deferred with a cancellation error
                    const cancellationError = new ArticleError({
                        url: articleId,
                        step: "fetch",
                        message: "Request was cancelled",
                    });

                    yield* Deferred.fail(request.deferred, cancellationError);

                    // Clean up immediately
                    yield* removeRequest(articleId);

                    yield* Effect.logInfo(`Cancelled request for article: ${articleId}`);
                }),

            getRequestStatus: (articleId: string) =>
                Effect.gen(function* () {
                    const requests = yield* Ref.get(activeRequests);
                    const request = requests.get(articleId);

                    if (!request) {
                        return null;
                    }

                    return yield* Ref.get(request.status);
                }),

            cleanupOldRequests: (maxAgeMs: number) =>
                Effect.gen(function* () {
                    const requests = yield* Ref.get(activeRequests);
                    const now = Date.now();
                    let cleanedCount = 0;

                    const toCleanup: string[] = [];

                    for (const [articleId, request] of requests) {
                        const status = yield* Ref.get(request.status);
                        const age = now - status.createdAt;

                        if (age > maxAgeMs && (status.status === "completed" || status.status === "failed" || status.status === "cancelled")) {
                            toCleanup.push(articleId);
                        }
                    }

                    for (const articleId of toCleanup) {
                        yield* removeRequest(articleId);
                        cleanedCount++;
                    }

                    if (cleanedCount > 0) {
                        yield* Effect.logInfo(`Cleaned up ${cleanedCount} old requests`);
                    }

                    return cleanedCount;
                }),

            getStats: () =>
                Effect.gen(function* () {
                    const requests = yield* Ref.get(activeRequests);
                    let totalRequests = 0;
                    let activeRequestsCount = 0;
                    let completedRequests = 0;
                    let failedRequests = 0;
                    let cancelledRequests = 0;

                    for (const request of requests.values()) {
                        const status = yield* Ref.get(request.status);
                        totalRequests++;

                        switch (status.status) {
                            case "pending":
                            case "in-progress":
                                activeRequestsCount++;
                                break;
                            case "completed":
                                completedRequests++;
                                break;
                            case "failed":
                                failedRequests++;
                                break;
                            case "cancelled":
                                cancelledRequests++;
                                break;
                        }
                    }

                    return {
                        totalRequests,
                        activeRequests: activeRequestsCount,
                        completedRequests,
                        failedRequests,
                        cancelledRequests,
                    };
                }),
        };
    });

/**
 * Layer for providing the RequestDeduplication service
 */
export const RequestDeduplicationServiceLive = Layer.effect(
    RequestDeduplication,
    makeRequestDeduplicationService()
);