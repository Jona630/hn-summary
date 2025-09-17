import { Effect, pipe, Schedule, Duration } from "effect";
import { ErrorRecoveryService, ErrorContext } from "./error-recovery.js";
import { ErrorMessageService, UserErrorMessage } from "./error-messages.js";
import { ErrorMonitoringService } from "./error-monitoring.js";

export interface ErrorHandlerOptions {
    readonly enableAutoRetry: boolean;
    readonly enableMonitoring: boolean;
    readonly enableUserNotification: boolean;
    readonly maxRetryAttempts?: number;
    readonly retryDelay?: Duration.Duration;
}

export interface ErrorHandlerResult<A> {
    readonly success: boolean;
    readonly data?: A;
    readonly error?: unknown;
    readonly userMessage?: UserErrorMessage;
    readonly errorId?: string;
    readonly recoveryAttempts: number;
}

export class ComprehensiveErrorHandler {

    /**
     * Handle any operation with comprehensive error recovery
     */
    static handleOperation<A, E>(
        operation: Effect.Effect<A, E>,
        context: ErrorContext,
        options: ErrorHandlerOptions = {
            enableAutoRetry: true,
            enableMonitoring: true,
            enableUserNotification: true
        }
    ): Effect.Effect<ErrorHandlerResult<A>, never> {

        let attemptCount = 0;
        let errorId: string | undefined;

        let wrappedOperation = pipe(
            operation,
            Effect.tap(() => Effect.sync(() => attemptCount++))
        );

        if (options.enableAutoRetry) {
            wrappedOperation = pipe(
                wrappedOperation,
                Effect.retry(
                    pipe(
                        Schedule.exponential(options.retryDelay ?? Duration.millis(100)),
                        Schedule.intersect(Schedule.recurs(options.maxRetryAttempts ?? 3)),
                        Schedule.whileInput((error: E) => {
                            const recovery = ErrorRecoveryService.getRecoveryInfo(error);
                            return recovery.canRetry && attemptCount < recovery.maxRetries;
                        })
                    )
                )
            );
        }

        if (options.enableMonitoring) {
            wrappedOperation = pipe(
                wrappedOperation,
                Effect.tapError((error) =>
                    pipe(
                        ErrorMonitoringService.logError(error, context, this.determineUserImpact(error)),
                        Effect.tap((id) => Effect.sync(() => { errorId = id; }))
                    )
                )
            );
        }

        return pipe(
            wrappedOperation,
            Effect.match({
                onFailure: (error) => ({
                    success: false,
                    error,
                    userMessage: options.enableUserNotification
                        ? ErrorMessageService.generateUserMessage(error, context, context.url)
                        : undefined,
                    errorId,
                    recoveryAttempts: attemptCount
                }),
                onSuccess: (data) => ({
                    success: true,
                    data,
                    recoveryAttempts: attemptCount
                })
            })
        );
    }

    /**
     * Handle article loading with specialized error recovery
     */
    static handleArticleLoad<A, E>(
        articleId: string,
        url: string,
        operation: Effect.Effect<A, E>,
        context: ErrorContext
    ): Effect.Effect<ErrorHandlerResult<A>, never> {

        const enhancedContext = {
            ...context,
            articleId,
            url,
            operation: "article_load"
        };

        return pipe(
            this.handleOperation(operation, enhancedContext),
            Effect.tap((result) =>
                result.success && result.errorId
                    ? ErrorMonitoringService.markErrorResolved(result.errorId)
                    : Effect.unit
            ),
            Effect.map((result) => ({
                ...result,
                userMessage: result.error && !result.success
                    ? ErrorMessageService.generateArticleErrorMessage(articleId, url, result.error, enhancedContext)
                    : result.userMessage
            }))
        );
    }

    /**
     * Handle feed loading with graceful degradation
     */
    static handleFeedLoad<A, E>(
        feedName: string,
        operation: Effect.Effect<A, E>,
        fallback: Effect.Effect<A, never>,
        context: ErrorContext
    ): Effect.Effect<ErrorHandlerResult<A>, never> {

        const enhancedContext = {
            ...context,
            operation: "feed_load"
        };

        return pipe(
            ErrorRecoveryService.withGracefulDegradation(operation, fallback, enhancedContext),
            Effect.match({
                onFailure: () => ({
                    success: false,
                    error: new Error("Unexpected failure in graceful degradation"),
                    recoveryAttempts: 0
                }),
                onSuccess: (data) => ({
                    success: true,
                    data,
                    recoveryAttempts: 0
                })
            })
        );
    }

    /**
     * Handle memory-critical operations
     */
    static handleMemoryOperation<A, E>(
        operation: Effect.Effect<A, E>,
        context: ErrorContext,
        memoryCleanup: Effect.Effect<void, never>
    ): Effect.Effect<ErrorHandlerResult<A>, never> {

        const enhancedContext = {
            ...context,
            operation: "memory_operation"
        };

        return pipe(
            operation,
            Effect.catchAll((error) =>
                pipe(
                    ErrorMonitoringService.logError(error, enhancedContext, "critical"),
                    Effect.flatMap(() => memoryCleanup),
                    Effect.flatMap(() => Effect.fail(error))
                )
            ),
            this.handleOperation(enhancedContext, {
                enableAutoRetry: false,
                enableMonitoring: true,
                enableUserNotification: true
            })
        );
    }

    /**
     * Create a fallback chain for multiple recovery strategies
     */
    static createFallbackChain<A>(
        strategies: Array<{
            name: string;
            operation: Effect.Effect<A, unknown>;
            condition?: (error: unknown) => boolean;
        }>,
        context: ErrorContext
    ): Effect.Effect<ErrorHandlerResult<A>, never> {

        const executeStrategy = (
            strategyIndex: number,
            previousErrors: unknown[] = []
        ): Effect.Effect<ErrorHandlerResult<A>, never> => {

            if (strategyIndex >= strategies.length) {
                const lastError = previousErrors[previousErrors.length - 1];
                return Effect.succeed({
                    success: false,
                    error: lastError,
                    userMessage: ErrorMessageService.generateUserMessage(lastError, context),
                    recoveryAttempts: strategies.length
                });
            }

            const strategy = strategies[strategyIndex];

            return pipe(
                strategy.operation,
                Effect.match({
                    onFailure: (error) => {
                        // Check if we should try this strategy based on the error
                        if (strategy.condition && !strategy.condition(error)) {
                            return executeStrategy(strategyIndex + 1, [...previousErrors, error]);
                        }

                        // Log the failed attempt
                        pipe(
                            ErrorMonitoringService.logError(
                                error,
                                { ...context, operation: `fallback_${strategy.name}` },
                                "minor"
                            ),
                            Effect.runSync
                        );

                        return executeStrategy(strategyIndex + 1, [...previousErrors, error]);
                    },
                    onSuccess: (data) => Effect.succeed({
                        success: true,
                        data,
                        recoveryAttempts: strategyIndex + 1
                    })
                }),
                Effect.flatten
            );
        };

        return executeStrategy(0);
    }

    /**
     * Handle batch operations with partial failure tolerance
     */
    static handleBatchOperation<A, E>(
        operations: Array<{ id: string; operation: Effect.Effect<A, E> }>,
        context: ErrorContext,
        failureThreshold: number = 0.5 // Allow 50% failures
    ): Effect.Effect<ErrorHandlerResult<A[]>, never> {

        return pipe(
            Effect.all(
                operations.map(({ id, operation }) =>
                    pipe(
                        ComprehensiveErrorHandler.handleOperation(operation, { ...context, operation: `batch_${id}` }),
                        Effect.map((result) => ({ id, result }))
                    )
                ),
                { concurrency: "unbounded" }
            ),
            Effect.map((results) => {
                const successful = results.filter(r => r.result.success);
                const failed = results.filter(r => !r.result.success);

                const successRate = successful.length / results.length;
                const isSuccess = successRate >= (1 - failureThreshold);

                if (isSuccess) {
                    return {
                        success: true,
                        data: successful.map(r => r.result.data!),
                        recoveryAttempts: Math.max(...results.map(r => r.result.recoveryAttempts))
                    };
                } else {
                    return {
                        success: false,
                        error: new Error(`Batch operation failed: ${failed.length}/${results.length} operations failed`),
                        userMessage: ErrorMessageService.generateUserMessage(
                            new Error(`${failed.length} out of ${results.length} operations failed`),
                            context
                        ),
                        recoveryAttempts: Math.max(...results.map(r => r.result.recoveryAttempts))
                    };
                }
            })
        );
    }

    private static determineUserImpact(error: unknown): "none" | "minor" | "major" | "critical" {
        if (error instanceof Error) {
            switch (error.constructor.name) {
                case "MemoryError":
                    return "critical";
                case "ArticleError":
                    return "major";
                case "HttpError":
                    return "minor";
                case "FeedError":
                    return "minor";
                default:
                    return "minor";
            }
        }
        return "minor";
    }
}