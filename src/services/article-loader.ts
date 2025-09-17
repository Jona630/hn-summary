import { Context, Effect, Layer, Schedule } from "effect";
import { ArticleError, HttpError, MemoryError } from "./errors";
import { HttpClient } from "./http-client";
import { MemoryMonitor, forceGarbageCollection } from "./memory-monitor";
import { ContentSizeManager, CONTENT_LIMITS, type ContentSizeManagerService } from "./content-size-manager";
import { PerformanceMetrics } from "./performance-metrics";
import { Readability } from "@mozilla/readability";
import DOMPurify from "dompurify";
import { parseHTML } from "linkedom";
import type { RSSMetadata } from "../lib/rss-metadata";

/**
 * Request for loading an article on-demand
 */
export interface ArticleLoadRequest {
    /** Unique article identifier */
    articleId: string;
    /** Article URL to fetch */
    url: string;
    /** Source of the article */
    source: string;
}

/**
 * Response from article loading operation
 */
export interface ArticleLoadResponse {
    /** Processed article content (HTML) */
    content: string;
    /** AI-generated summary (placeholder for now) */
    summary?: string;
    /** Time taken to load the article in milliseconds */
    loadTime: number;
    /** Whether the content was served from cache */
    cached: boolean;
    /** Original metadata */
    metadata: RSSMetadata;
}

/**
 * Loading status for tracking progress
 */
export interface LoadingStatus {
    /** Article identifier */
    articleId: string;
    /** Current loading status */
    status: "pending" | "loading" | "complete" | "error";
    /** Loading progress (0-100) */
    progress?: number;
    /** Estimated time remaining in milliseconds */
    estimatedTime?: number;
    /** Error message if status is "error" */
    error?: string;
}

/**
 * Service interface for on-demand article loading
 */
export interface ArticleLoaderService {
    /**
     * Load an article on-demand with timeout and retry logic
     */
    readonly loadArticle: (
        request: ArticleLoadRequest
    ) => Effect.Effect<ArticleLoadResponse, ArticleError | HttpError | MemoryError, HttpClient | MemoryMonitor | ContentSizeManagerService | PerformanceMetrics>;

    /**
     * Get current loading status for an article
     */
    readonly getLoadingStatus: (
        articleId: string
    ) => Effect.Effect<LoadingStatus | null, never>;

    /**
     * Cancel an ongoing article load operation
     */
    readonly cancelLoad: (
        articleId: string
    ) => Effect.Effect<void, never, PerformanceMetrics>;
}

/**
 * Create the service tag
 */
export class ArticleLoader extends Context.Tag("ArticleLoader")<
    ArticleLoader,
    ArticleLoaderService
>() { }

/**
 * Helper function to normalize URLs in HTML content
 */
const normalizeUrls = (
    document: any,
    baseUrl: string
): Effect.Effect<void, never> =>
    Effect.sync(() => {
        // Fix image URLs
        [...document.getElementsByTagName("img")].forEach((img) => {
            img.src = new URL(img.src, baseUrl).href;
        });

        // Fix link URLs and add security attributes
        [...document.getElementsByTagName("a")].forEach((link) => {
            link.href = new URL(link.href, baseUrl).href;
            link.setAttribute("target", "_blank");
            link.setAttribute("rel", "noopener nofollow");
        });
    });

/**
 * Parse article content using Readability with memory optimization
 */
const parseArticleContent = (
    html: string,
    url: string
): Effect.Effect<string | null, ArticleError | MemoryError, MemoryMonitor | ContentSizeManagerService> =>
    Effect.gen(function* () {
        const memoryMonitor = yield* MemoryMonitor;
        const contentSizeManager = yield* ContentSizeManager;

        // Check memory pressure before processing
        const pressure = yield* memoryMonitor.checkMemoryPressure();
        if (pressure === "critical") {
            return yield* Effect.fail(
                new MemoryError({
                    level: pressure,
                    message: `Cannot parse article under critical memory pressure: ${url}`,
                    currentUsage: yield* memoryMonitor.getCurrentUsage(),
                })
            );
        }

        // Validate content size before processing
        const isValidSize = yield* contentSizeManager.validateContentSize(html);
        let processableHtml = html;

        if (!isValidSize) {
            yield* Effect.logWarning(
                `Article HTML exceeds size limit (${html.length} bytes), truncating: ${url}`
            );
            processableHtml = yield* contentSizeManager.truncateContent(
                html,
                CONTENT_LIMITS.RAW_HTML_MAX
            );
        }

        // Parse HTML with memory guard
        const parseWithMemoryGuard = memoryMonitor.withMemoryGuard(
            Effect.sync(() => {
                const { document } = parseHTML(processableHtml);
                return document;
            })
        );

        const document = yield* parseWithMemoryGuard;

        // Normalize URLs first
        yield* normalizeUrls(document, url);

        // Try to create Readability instance with memory guard
        const reader = yield* memoryMonitor.withMemoryGuard(
            Effect.try({
                try: () => new Readability(document),
                catch: (error) =>
                    new ArticleError({
                        url,
                        step: "parse",
                        message: `Readability error: ${error}`,
                    }),
            })
        );

        // Parse the article with memory guard
        const article = yield* memoryMonitor.withMemoryGuard(
            Effect.sync(() => reader.parse())
        );

        if (!article?.content) {
            return null;
        }

        // Check if processed content size is within limits
        if (article.content.length > CONTENT_LIMITS.PROCESSED_MAX) {
            yield* Effect.logWarning(
                `Processed article content exceeds size limit (${article.content.length} bytes), truncating: ${url}`
            );
            const truncatedContent = yield* contentSizeManager.truncateContent(
                article.content,
                CONTENT_LIMITS.PROCESSED_MAX
            );
            article.content = truncatedContent;
        }

        // Clean the HTML content with memory guard
        const cleanArticle = yield* memoryMonitor.withMemoryGuard(
            Effect.sync(() => {
                const { window } = parseHTML("");
                const purify = DOMPurify(window);
                return purify.sanitize(article.content);
            })
        );

        // Force garbage collection after processing large content
        yield* forceGarbageCollection();

        return cleanArticle;
    }).pipe(
        Effect.catchAll((error) => {
            // Log the error but don't fail for non-memory errors - return null for no content
            if (error._tag === "MemoryError") {
                return Effect.fail(error);
            }
            return Effect.as(
                Effect.logWarning(`Failed to parse article ${url}: ${error.message}`),
                null
            );
        })
    );

/**
 * Exponential backoff schedule for retries
 * - 3 attempts maximum
 * - Base delay of 500ms
 * - Exponential backoff with jitter
 */
const retrySchedule = Schedule.exponential("500 millis").pipe(
    Schedule.jittered,
    Schedule.intersect(Schedule.recurs(2)) // 2 retries = 3 total attempts
);

/**
 * Fast retry schedule for testing
 * - 3 attempts maximum  
 * - Base delay of 1ms
 * - No jitter for predictable testing
 */
const testRetrySchedule = Schedule.exponential("1 millis").pipe(
    Schedule.intersect(Schedule.recurs(2)) // 2 retries = 3 total attempts
);

/**
 * Implementation of ArticleLoaderService
 */
const makeArticleLoaderService = (): ArticleLoaderService => {
    // In-memory storage for loading states
    const loadingStates = new Map<string, LoadingStatus>();

    return {
        loadArticle: (request: ArticleLoadRequest) =>
            Effect.gen(function* () {
                const startTime = Date.now();
                const httpClient = yield* HttpClient;
                const memoryMonitor = yield* MemoryMonitor;
                const performanceMetrics = yield* PerformanceMetrics;

                // Record article load start event
                yield* performanceMetrics.recordEvent({
                    type: "article_load_start",
                    articleId: request.articleId,
                    timestamp: startTime,
                });

                // Set initial loading state
                loadingStates.set(request.articleId, {
                    articleId: request.articleId,
                    status: "loading",
                    progress: 0,
                });

                yield* Effect.logInfo(`Starting article load: ${request.url} (${request.articleId})`);

                // Step 1: Fetch article HTML with timeout and retry logic
                const fetchArticle = httpClient.get(request.url, {
                    cacheTtl: 60 * 60 * 24, // 24 hours
                    cacheEverything: true,
                    timeout: 5000, // 5 second timeout as per requirements
                }).pipe(
                    Effect.tap(() => {
                        // Update progress
                        const currentState = loadingStates.get(request.articleId);
                        if (currentState) {
                            loadingStates.set(request.articleId, {
                                ...currentState,
                                progress: 30,
                            });
                        }
                    }),
                    Effect.mapError((error) => {
                        if (error._tag === "HttpError") {
                            return new ArticleError({
                                url: request.url,
                                step: "fetch",
                                message: `Failed to fetch article: ${error.message}`,
                                cause: error,
                            });
                        }
                        return error;
                    }),
                    Effect.retry(retrySchedule),
                    Effect.tapError((error) =>
                        Effect.logWarning(
                            `Failed to fetch article after retries: ${request.url} - ${error.message}`
                        )
                    )
                );

                const html = yield* memoryMonitor.withMemoryGuard(fetchArticle);

                // Update progress after successful fetch
                const currentState = loadingStates.get(request.articleId);
                if (currentState) {
                    loadingStates.set(request.articleId, {
                        ...currentState,
                        progress: 60,
                    });
                }

                // Step 2: Parse and clean the article content
                yield* Effect.logInfo(`Parsing article content: ${request.url}`);

                const cleanArticle = yield* parseArticleContent(html, request.url).pipe(
                    Effect.tap(() => {
                        // Update progress after parsing
                        const state = loadingStates.get(request.articleId);
                        if (state) {
                            loadingStates.set(request.articleId, {
                                ...state,
                                progress: 90,
                            });
                        }
                    }),
                    Effect.mapError((error) => {
                        if (error._tag === "MemoryError") {
                            return error;
                        }
                        return new ArticleError({
                            url: request.url,
                            step: "parse",
                            message: `Failed to parse article: ${error.message}`,
                        });
                    })
                );

                if (!cleanArticle) {
                    const error = new ArticleError({
                        url: request.url,
                        step: "parse",
                        message: "No content could be extracted from the article",
                    });

                    // Update loading state to error
                    loadingStates.set(request.articleId, {
                        articleId: request.articleId,
                        status: "error",
                        error: error.message,
                    });

                    return yield* Effect.fail(error);
                }

                const loadTime = Date.now() - startTime;

                // Record successful article load
                yield* performanceMetrics.recordEvent({
                    type: "article_load_complete",
                    articleId: request.articleId,
                    loadTime,
                    success: true,
                    timestamp: Date.now(),
                });

                // Create response
                const response: ArticleLoadResponse = {
                    content: cleanArticle,
                    summary: "Summary unavailable.", // Placeholder for AI summarization
                    loadTime,
                    cached: false, // This service doesn't handle caching directly
                    metadata: {
                        id: request.articleId,
                        title: "", // Will be filled by caller
                        url: request.url,
                        source: request.source as any,
                    },
                };

                // Update loading state to complete
                loadingStates.set(request.articleId, {
                    articleId: request.articleId,
                    status: "complete",
                    progress: 100,
                });

                yield* Effect.logInfo(
                    `Successfully loaded article: ${request.url} (${loadTime}ms)`
                );

                return response;
            }).pipe(
                Effect.withLogSpan("loadArticle"),
                Effect.tapError((error) =>
                    Effect.gen(function* () {
                        const performanceMetrics = yield* PerformanceMetrics;
                        const loadTime = Date.now() - startTime;

                        // Record failed article load
                        yield* performanceMetrics.recordEvent({
                            type: "article_load_complete",
                            articleId: request.articleId,
                            loadTime,
                            success: false,
                            timestamp: Date.now(),
                        });

                        // Update loading state to error on any failure
                        loadingStates.set(request.articleId, {
                            articleId: request.articleId,
                            status: "error",
                            error: error.message,
                        });

                        const errorMessage = error._tag === "MemoryError"
                            ? `Memory error loading article ${request.url}: ${error.message} (${error.level} pressure)`
                            : `Failed to load article ${request.url}: ${error.message}`;

                        return yield* Effect.logError(errorMessage);
                    })
                )
            ),

        getLoadingStatus: (articleId: string) =>
            Effect.sync(() => {
                return loadingStates.get(articleId) || null;
            }),

        cancelLoad: (articleId: string) =>
            Effect.gen(function* () {
                const performanceMetrics = yield* PerformanceMetrics;

                // Record cancellation event
                yield* performanceMetrics.recordEvent({
                    type: "request_cancelled",
                    articleId,
                    timestamp: Date.now(),
                });

                // Remove from loading states
                loadingStates.delete(articleId);
                // Note: Actual request cancellation would require more complex state management
                // with AbortController, which could be added in a future iteration

                yield* Effect.logInfo(`Cancelled article load: ${articleId}`);
            }),
    };
};

/**
 * Layer for providing the ArticleLoader service
 */
export const ArticleLoaderServiceLive = Layer.effect(
    ArticleLoader,
    Effect.sync(() => makeArticleLoaderService())
);