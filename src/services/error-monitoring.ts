import { Effect, pipe, Ref, Array as Arr } from "effect";
import { ErrorContext } from "./error-recovery.js";

export interface ErrorLog {
    readonly id: string;
    readonly timestamp: Date;
    readonly error: ErrorDetails;
    readonly context: ErrorContext;
    readonly recovery: RecoveryAttempt[];
    readonly resolved: boolean;
    readonly userImpact: "none" | "minor" | "major" | "critical";
}

export interface ErrorDetails {
    readonly type: string;
    readonly message: string;
    readonly stack?: string;
    readonly code?: string | number;
    readonly url?: string;
}

export interface RecoveryAttempt {
    readonly timestamp: Date;
    readonly strategy: string;
    readonly success: boolean;
    readonly duration: number;
    readonly error?: string;
}

export interface ErrorMetrics {
    readonly totalErrors: number;
    readonly errorsByType: Record<string, number>;
    readonly errorsByOperation: Record<string, number>;
    readonly recoverySuccessRate: number;
    readonly averageRecoveryTime: number;
    readonly criticalErrors: number;
    readonly recentErrors: ErrorLog[];
}

export class ErrorMonitoringService {
    private static errorLogs = Ref.unsafeMake<ErrorLog[]>([]);
    private static maxLogSize = 1000;

    /**
     * Log an error with context and recovery information
     */
    static logError(
        error: unknown,
        context: ErrorContext,
        userImpact: "none" | "minor" | "major" | "critical" = "minor"
    ): Effect.Effect<string, never> {
        return pipe(
            Effect.sync(() => ({
                id: this.generateErrorId(),
                timestamp: new Date(),
                error: this.extractErrorDetails(error),
                context,
                recovery: [],
                resolved: false,
                userImpact
            })),
            Effect.flatMap((errorLog) =>
                pipe(
                    Ref.update(this.errorLogs, (logs) =>
                        pipe(
                            logs,
                            Arr.append(errorLog),
                            (newLogs) => newLogs.length > this.maxLogSize
                                ? newLogs.slice(-this.maxLogSize)
                                : newLogs
                        )
                    ),
                    Effect.map(() => errorLog.id)
                )
            ),
            Effect.tap((errorId) =>
                Effect.sync(() => this.sendToExternalMonitoring(errorId, error, context))
            )
        );
    }

    /**
     * Log a recovery attempt for an error
     */
    static logRecoveryAttempt(
        errorId: string,
        strategy: string,
        success: boolean,
        duration: number,
        error?: string
    ): Effect.Effect<void, never> {
        const attempt: RecoveryAttempt = {
            timestamp: new Date(),
            strategy,
            success,
            duration,
            error
        };

        return pipe(
            Ref.update(this.errorLogs, (logs) =>
                logs.map(log =>
                    log.id === errorId
                        ? {
                            ...log,
                            recovery: [...log.recovery, attempt],
                            resolved: success
                        }
                        : log
                )
            )
        );
    }

    /**
     * Mark an error as resolved
     */
    static markErrorResolved(errorId: string): Effect.Effect<void, never> {
        return pipe(
            Ref.update(this.errorLogs, (logs) =>
                logs.map(log =>
                    log.id === errorId ? { ...log, resolved: true } : log
                )
            )
        );
    }

    /**
     * Get error metrics and statistics
     */
    static getErrorMetrics(): Effect.Effect<ErrorMetrics, never> {
        return pipe(
            Ref.get(this.errorLogs),
            Effect.map((logs) => {
                const totalErrors = logs.length;
                const errorsByType = this.groupBy(logs, log => log.error.type);
                const errorsByOperation = this.groupBy(logs, log => log.context.operation);

                const recoveryAttempts = logs.flatMap(log => log.recovery);
                const successfulRecoveries = recoveryAttempts.filter(attempt => attempt.success);
                const recoverySuccessRate = recoveryAttempts.length > 0
                    ? successfulRecoveries.length / recoveryAttempts.length
                    : 0;

                const averageRecoveryTime = successfulRecoveries.length > 0
                    ? successfulRecoveries.reduce((sum, attempt) => sum + attempt.duration, 0) / successfulRecoveries.length
                    : 0;

                const criticalErrors = logs.filter(log => log.userImpact === "critical").length;
                const recentErrors = logs
                    .filter(log => Date.now() - log.timestamp.getTime() < 3600000) // Last hour
                    .slice(-10);

                return {
                    totalErrors,
                    errorsByType,
                    errorsByOperation,
                    recoverySuccessRate,
                    averageRecoveryTime,
                    criticalErrors,
                    recentErrors
                };
            })
        );
    }

    /**
     * Get recent errors for debugging
     */
    static getRecentErrors(limit: number = 50): Effect.Effect<ErrorLog[], never> {
        return pipe(
            Ref.get(this.errorLogs),
            Effect.map((logs) =>
                logs
                    .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
                    .slice(0, limit)
            )
        );
    }

    /**
     * Get unresolved errors
     */
    static getUnresolvedErrors(): Effect.Effect<ErrorLog[], never> {
        return pipe(
            Ref.get(this.errorLogs),
            Effect.map((logs) =>
                logs.filter(log => !log.resolved)
            )
        );
    }

    /**
     * Clear old error logs
     */
    static clearOldLogs(olderThanHours: number = 24): Effect.Effect<number, never> {
        const cutoffTime = Date.now() - (olderThanHours * 3600000);

        return pipe(
            Ref.modify(this.errorLogs, (logs) => {
                const filteredLogs = logs.filter(log => log.timestamp.getTime() > cutoffTime);
                const removedCount = logs.length - filteredLogs.length;
                return [removedCount, filteredLogs];
            })
        );
    }

    /**
     * Export error logs for external analysis
     */
    static exportErrorLogs(): Effect.Effect<string, never> {
        return pipe(
            Ref.get(this.errorLogs),
            Effect.map((logs) => JSON.stringify(logs, null, 2))
        );
    }

    private static generateErrorId(): string {
        return `err_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    }

    private static extractErrorDetails(error: unknown): ErrorDetails {
        if (error instanceof Error) {
            return {
                type: error.constructor.name,
                message: error.message,
                stack: error.stack,
                code: 'code' in error ? error.code as string | number : undefined,
                url: 'url' in error ? error.url as string : undefined
            };
        }

        if (typeof error === 'string') {
            return {
                type: 'StringError',
                message: error
            };
        }

        return {
            type: 'UnknownError',
            message: String(error)
        };
    }

    private static groupBy<T>(
        array: T[],
        keyFn: (item: T) => string
    ): Record<string, number> {
        return array.reduce((acc, item) => {
            const key = keyFn(item);
            acc[key] = (acc[key] || 0) + 1;
            return acc;
        }, {} as Record<string, number>);
    }

    private static sendToExternalMonitoring(
        errorId: string,
        error: unknown,
        context: ErrorContext
    ): void {
        // In a real application, this would send to external monitoring services
        // like Sentry, DataDog, CloudWatch, etc.

        // For now, we'll use console logging with structured data
        if (context.operation === "article_load" || context.operation === "feed_fetch") {
            console.warn("Error monitoring:", {
                errorId,
                error: error instanceof Error ? {
                    name: error.name,
                    message: error.message,
                    stack: error.stack?.split('\n').slice(0, 5) // Truncate stack trace
                } : error,
                context: {
                    ...context,
                    timestamp: context.timestamp.toISOString()
                },
                severity: this.getErrorSeverity(error),
                tags: this.generateErrorTags(error, context)
            });
        }
    }

    private static getErrorSeverity(error: unknown): "low" | "medium" | "high" | "critical" {
        if (error instanceof Error) {
            switch (error.constructor.name) {
                case "MemoryError":
                    return "critical";
                case "ArticleError":
                case "HttpError":
                    return "medium";
                case "FeedError":
                    return "low";
                default:
                    return "medium";
            }
        }
        return "low";
    }

    private static generateErrorTags(error: unknown, context: ErrorContext): string[] {
        const tags: string[] = [];

        if (error instanceof Error) {
            tags.push(`error_type:${error.constructor.name}`);
        }

        tags.push(`operation:${context.operation}`);

        if (context.url) {
            try {
                const url = new URL(context.url);
                tags.push(`domain:${url.hostname}`);
            } catch {
                // Invalid URL, skip domain tag
            }
        }

        if (context.articleId) {
            tags.push("has_article_id:true");
        }

        return tags;
    }
}