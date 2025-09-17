import { Effect, pipe } from "effect";
import { ComprehensiveErrorHandler } from "./comprehensive-error-handler.js";
import { ErrorMessageService } from "./error-messages.js";
import { ErrorMonitoringService } from "./error-monitoring.js";
import { ArticleError, HttpError, FeedError } from "./errors.js";

/**
 * Example integration showing how to use the comprehensive error handling system
 * in real application scenarios
 */

// Example 1: Article loading with comprehensive error handling
export const loadArticleWithErrorHandling = (articleId: string, url: string) => {
    const mockArticleLoad = Effect.gen(function* () {
        // Simulate network request that might fail
        const random = Math.random();
        if (random < 0.3) {
            yield* Effect.fail(new HttpError({
                status: 500,
                message: "Server temporarily unavailable"
            }));
        }
        if (random < 0.1) {
            yield* Effect.fail(new ArticleError({
                url,
                step: "parse",
                message: "Invalid article format"
            }));
        }

        return `Article content for ${articleId}`;
    });

    return ComprehensiveErrorHandler.handleArticleLoad(
        articleId,
        url,
        mockArticleLoad,
        {
            operation: "article_load",
            timestamp: new Date(),
            sessionId: "user_session_123"
        }
    );
};

// Example 2: Feed loading with graceful degradation
export const loadFeedWithFallback = (feedName: string) => {
    const primaryFeedLoad = Effect.gen(function* () {
        // Simulate feed that might be unavailable
        if (Math.random() < 0.4) {
            yield* Effect.fail(new FeedError({
                message: `${feedName} feed is temporarily unavailable`
            }));
        }

        return [`Fresh article 1 from ${feedName}`, `Fresh article 2 from ${feedName}`];
    });

    const cachedFeedFallback = Effect.succeed([
        `Cached article 1 from ${feedName}`,
        `Cached article 2 from ${feedName}`
    ]);

    return ComprehensiveErrorHandler.handleFeedLoad(
        feedName,
        primaryFeedLoad,
        cachedFeedFallback,
        {
            operation: "feed_load",
            timestamp: new Date(),
            sessionId: "system"
        }
    );
};

// Example 3: Batch operations with partial failure tolerance
export const loadMultipleArticles = (articleIds: string[]) => {
    const operations = articleIds.map(id => ({
        id,
        operation: Effect.gen(function* () {
            // Simulate some articles failing to load
            if (Math.random() < 0.2) {
                yield* Effect.fail(new ArticleError({
                    url: `https://example.com/${id}`,
                    step: "fetch",
                    message: "Network timeout"
                }));
            }

            return `Content for article ${id}`;
        })
    }));

    return ComprehensiveErrorHandler.handleBatchOperation(
        operations,
        {
            operation: "batch_article_load",
            timestamp: new Date(),
            sessionId: "user_session_123"
        },
        0.3 // Allow 30% failures
    );
};

// Example 4: Fallback chain for multiple recovery strategies
export const loadArticleWithMultipleFallbacks = (articleId: string, url: string) => {
    const strategies = [
        {
            name: "primary_source",
            operation: Effect.gen(function* () {
                // Primary source - might fail
                if (Math.random() < 0.5) {
                    yield* Effect.fail(new HttpError({
                        status: 503,
                        message: "Primary source unavailable"
                    }));
                }
                return `Primary content for ${articleId}`;
            })
        },
        {
            name: "mirror_source",
            operation: Effect.gen(function* () {
                // Mirror source - might also fail
                if (Math.random() < 0.3) {
                    yield* Effect.fail(new HttpError({
                        status: 404,
                        message: "Mirror source not found"
                    }));
                }
                return `Mirror content for ${articleId}`;
            })
        },
        {
            name: "cached_content",
            operation: Effect.succeed(`Cached content for ${articleId}`)
        }
    ];

    return ComprehensiveErrorHandler.createFallbackChain(
        strategies,
        {
            operation: "article_load_with_fallbacks",
            timestamp: new Date(),
            articleId,
            url
        }
    );
};

// Example 5: Error monitoring and metrics
export const getErrorDashboard = () => {
    return pipe(
        ErrorMonitoringService.getErrorMetrics(),
        Effect.flatMap((metrics) =>
            pipe(
                ErrorMonitoringService.getUnresolvedErrors(),
                Effect.map((unresolved) => ({
                    metrics,
                    unresolved,
                    summary: {
                        totalErrors: metrics.totalErrors,
                        criticalErrors: metrics.criticalErrors,
                        recoveryRate: `${Math.round(metrics.recoverySuccessRate * 100)}%`,
                        avgRecoveryTime: `${Math.round(metrics.averageRecoveryTime)}ms`,
                        unresolvedCount: unresolved.length
                    }
                }))
            )
        )
    );
};

// Example 6: User-friendly error message generation
export const generateUserFriendlyError = (error: unknown, context: { articleId?: string; url?: string }) => {
    if (context.articleId && context.url) {
        return ErrorMessageService.generateArticleErrorMessage(
            context.articleId,
            context.url,
            error,
            {
                operation: "article_load",
                timestamp: new Date(),
                articleId: context.articleId,
                url: context.url
            }
        );
    }

    return ErrorMessageService.generateUserMessage(
        error,
        {
            operation: "general_operation",
            timestamp: new Date()
        },
        context.url
    );
};

// Example usage in a route handler (pseudo-code)
export const exampleRouteHandler = async (articleId: string, url: string) => {
    const result = await Effect.runPromise(
        loadArticleWithErrorHandling(articleId, url)
    );

    if (result.success) {
        return {
            status: 200,
            data: result.data,
            cached: false
        };
    } else {
        // Generate user-friendly error response
        const userMessage = generateUserFriendlyError(result.error, { articleId, url });

        return {
            status: result.userMessage?.severity === "critical" ? 503 : 500,
            error: {
                title: userMessage.title,
                message: userMessage.message,
                actions: userMessage.actions,
                canRetry: userMessage.autoRetry?.enabled || false
            }
        };
    }
};