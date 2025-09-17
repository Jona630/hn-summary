import { Effect, Schedule, Duration, pipe, Option, Array as Arr } from "effect";
import {
    ArticleError,
    HttpError,
    FeedError,
    MemoryError,
    DeduplicationError,
    StreamingError,
    CompressionError,
    KVError,
    AIError
} from "./errors.js";

// Enhanced error types with recovery information
export interface ErrorRecoveryInfo {
    readonly canRetry: boolean;
    readonly maxRetries: number;
    readonly retryDelay: Duration.Duration;
    readonly fallbackAction?: string;
    readonly userMessage: string;
    readonly actionableSteps: readonly string[];
}

export interface ErrorContext {
    readonly articleId?: string;
    readonly url?: string;
    readonly operation: string;
    readonly timestamp: Date;
    readonly userAgent?: string;
    readonly sessionId?: string;
}

// Error recovery strategies
export class ErrorRecoveryService {

    /**
     * Get recovery information for any error type
     */
    static getRecoveryInfo(error: unknown): ErrorRecoveryInfo {
        if (error instanceof ArticleError) {
            return this.getArticleErrorRecovery(error);
        }

        if (error instanceof HttpError) {
            return this.getHttpErrorRecovery(error);
        }

        if (error instanceof FeedError) {
            return this.getFeedErrorRecovery(error);
        }

        if (error instanceof MemoryError) {
            return this.getMemoryErrorRecovery(error);
        }

        if (error instanceof DeduplicationError) {
            return this.getDeduplicationErrorRecovery(error);
        }

        if (error instanceof StreamingError) {
            return this.getStreamingErrorRecovery(error);
        }

        if (error instanceof CompressionError) {
            return this.getCompressionErrorRecovery(error);
        }

        if (error instanceof KVError) {
            return this.getKVErrorRecovery(error);
        }

        if (error instanceof AIError) {
            return this.getAIErrorRecovery(error);
        }

        // Generic error recovery
        return this.getGenericErrorRecovery(error);
    }

    /**
     * Execute operation with automatic retry and recovery
     */
    static withRetry<A, E>(
        operation: Effect.Effect<A, E>,
        context: ErrorContext
    ): Effect.Effect<A, E> {
        return pipe(
            operation,
            Effect.retry(
                pipe(
                    Schedule.exponential(Duration.millis(100)),
                    Schedule.intersect(Schedule.recurs(3)),
                    Schedule.whileInput((error: E) => {
                        const recovery = this.getRecoveryInfo(error);
                        return recovery.canRetry;
                    })
                )
            ),
            Effect.tapError((error) =>
                Effect.sync(() => this.logError(error, context))
            )
        );
    }

    /**
     * Execute operation with graceful degradation
     */
    static withGracefulDegradation<A, E>(
        operation: Effect.Effect<A, E>,
        fallback: Effect.Effect<A, never>,
        context: ErrorContext
    ): Effect.Effect<A, never> {
        return pipe(
            operation,
            Effect.catchAll((error) =>
                pipe(
                    Effect.sync(() => this.logError(error, context)),
                    Effect.flatMap(() => fallback)
                )
            )
        );
    }

    private static getArticleErrorRecovery(error: ArticleError): ErrorRecoveryInfo {
        switch (error.step) {
            case "fetch":
                return {
                    canRetry: true,
                    maxRetries: 3,
                    retryDelay: Duration.seconds(2),
                    fallbackAction: "show_original_link",
                    userMessage: "Unable to load article content. The source may be temporarily unavailable.",
                    actionableSteps: [
                        "Try again in a few moments",
                        "Check your internet connection",
                        "Visit the original article using the link below"
                    ]
                };

            case "parse":
                return {
                    canRetry: false,
                    maxRetries: 0,
                    retryDelay: Duration.zero,
                    fallbackAction: "show_original_link",
                    userMessage: "This article format isn't supported. You can read it on the original site.",
                    actionableSteps: [
                        "Visit the original article using the link below",
                        "Report this issue if it persists"
                    ]
                };

            case "summarize":
                return {
                    canRetry: true,
                    maxRetries: 2,
                    retryDelay: Duration.seconds(1),
                    fallbackAction: "show_without_summary",
                    userMessage: "Article loaded successfully, but summary generation failed.",
                    actionableSteps: [
                        "The full article is available below",
                        "Summary will be generated automatically if you refresh"
                    ]
                };

            default:
                return {
                    canRetry: true,
                    maxRetries: 2,
                    retryDelay: Duration.seconds(1),
                    fallbackAction: "show_original_link",
                    userMessage: "Something went wrong while processing this article.",
                    actionableSteps: [
                        "Try loading the article again",
                        "Visit the original source if the problem persists"
                    ]
                };
        }
    }

    private static getHttpErrorRecovery(error: HttpError): ErrorRecoveryInfo {
        const status = error.status ?? 0;

        if (status >= 500) {
            return {
                canRetry: true,
                maxRetries: 3,
                retryDelay: Duration.seconds(5),
                fallbackAction: "show_original_link",
                userMessage: "The source website is experiencing issues.",
                actionableSteps: [
                    "We'll try again automatically",
                    "Visit the original article if this persists"
                ]
            };
        }

        if (status === 404) {
            return {
                canRetry: false,
                maxRetries: 0,
                retryDelay: Duration.zero,
                fallbackAction: "show_original_link",
                userMessage: "This article is no longer available at the source.",
                actionableSteps: [
                    "The article may have been moved or deleted",
                    "Try visiting the main website"
                ]
            };
        }

        if (status === 403 || status === 401) {
            return {
                canRetry: false,
                maxRetries: 0,
                retryDelay: Duration.zero,
                fallbackAction: "show_original_link",
                userMessage: "This article requires special access to view.",
                actionableSteps: [
                    "Visit the original site to read this article",
                    "You may need to sign in or subscribe"
                ]
            };
        }

        return {
            canRetry: true,
            maxRetries: 2,
            retryDelay: Duration.seconds(3),
            fallbackAction: "show_original_link",
            userMessage: "Unable to connect to the article source.",
            actionableSteps: [
                "Check your internet connection",
                "Try again in a few moments"
            ]
        };
    }

    private static getFeedErrorRecovery(error: FeedError): ErrorRecoveryInfo {
        return {
            canRetry: true,
            maxRetries: 2,
            retryDelay: Duration.seconds(10),
            fallbackAction: "show_cached_feed",
            userMessage: "Unable to fetch the latest articles from this source.",
            actionableSteps: [
                "Showing previously loaded articles",
                "New articles will appear when the source is available"
            ]
        };
    }

    private static getMemoryErrorRecovery(error: MemoryError): ErrorRecoveryInfo {
        if (error.level === "critical") {
            return {
                canRetry: false,
                maxRetries: 0,
                retryDelay: Duration.zero,
                fallbackAction: "clear_cache_and_reload",
                userMessage: "System memory is critically low.",
                actionableSteps: [
                    "Clearing cache to free up memory",
                    "Please refresh the page",
                    "Close other browser tabs if possible"
                ]
            };
        }

        return {
            canRetry: true,
            maxRetries: 1,
            retryDelay: Duration.seconds(2),
            fallbackAction: "reduce_cache_size",
            userMessage: "System is running low on memory.",
            actionableSteps: [
                "Optimizing memory usage automatically",
                "Some cached articles may be cleared"
            ]
        };
    }

    private static getDeduplicationErrorRecovery(error: DeduplicationError): ErrorRecoveryInfo {
        return {
            canRetry: true,
            maxRetries: 2,
            retryDelay: Duration.millis(500),
            fallbackAction: "bypass_deduplication",
            userMessage: "Multiple requests for this article are being processed.",
            actionableSteps: [
                "Please wait while we load the article",
                "This helps prevent duplicate requests"
            ]
        };
    }

    private static getStreamingErrorRecovery(error: StreamingError): ErrorRecoveryInfo {
        return {
            canRetry: true,
            maxRetries: 2,
            retryDelay: Duration.seconds(1),
            fallbackAction: "use_standard_fetch",
            userMessage: "Switching to standard loading method.",
            actionableSteps: [
                "Article loading will continue normally",
                "This may take a bit longer than usual"
            ]
        };
    }

    private static getCompressionErrorRecovery(error: CompressionError): ErrorRecoveryInfo {
        return {
            canRetry: false,
            maxRetries: 0,
            retryDelay: Duration.zero,
            fallbackAction: "use_uncompressed",
            userMessage: "Using uncompressed content for better compatibility.",
            actionableSteps: [
                "Article content is loading normally",
                "Performance may be slightly reduced"
            ]
        };
    }

    private static getKVErrorRecovery(error: KVError): ErrorRecoveryInfo {
        return {
            canRetry: true,
            maxRetries: 2,
            retryDelay: Duration.seconds(1),
            fallbackAction: "skip_caching",
            userMessage: "Cache storage is temporarily unavailable.",
            actionableSteps: [
                "Articles will load directly from sources",
                "Caching will resume automatically"
            ]
        };
    }

    private static getAIErrorRecovery(error: AIError): ErrorRecoveryInfo {
        return {
            canRetry: true,
            maxRetries: 2,
            retryDelay: Duration.seconds(3),
            fallbackAction: "skip_ai_processing",
            userMessage: "AI processing is temporarily unavailable.",
            actionableSteps: [
                "Articles will load without AI summaries",
                "Full content is still available"
            ]
        };
    }

    private static getGenericErrorRecovery(error: unknown): ErrorRecoveryInfo {
        return {
            canRetry: true,
            maxRetries: 1,
            retryDelay: Duration.seconds(2),
            fallbackAction: "show_error_message",
            userMessage: "An unexpected error occurred.",
            actionableSteps: [
                "Please try again",
                "Refresh the page if the problem persists"
            ]
        };
    }

    private static logError(error: unknown, context: ErrorContext): void {
        const recovery = this.getRecoveryInfo(error);

        console.error("Error occurred:", {
            error: error instanceof Error ? {
                name: error.name,
                message: error.message,
                stack: error.stack
            } : error,
            context,
            recovery: {
                canRetry: recovery.canRetry,
                maxRetries: recovery.maxRetries,
                fallbackAction: recovery.fallbackAction
            },
            timestamp: new Date().toISOString()
        });
    }
}