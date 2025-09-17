import { Effect, pipe } from "effect";
import { ErrorRecoveryService, ErrorRecoveryInfo, ErrorContext } from "./error-recovery.js";

export interface UserErrorMessage {
    readonly title: string;
    readonly message: string;
    readonly actions: readonly ErrorAction[];
    readonly severity: "info" | "warning" | "error" | "critical";
    readonly canDismiss: boolean;
    readonly autoRetry?: {
        readonly enabled: boolean;
        readonly countdown: number;
        readonly maxAttempts: number;
    };
}

export interface ErrorAction {
    readonly id: string;
    readonly label: string;
    readonly type: "primary" | "secondary" | "link";
    readonly action: "retry" | "fallback" | "external_link" | "dismiss";
    readonly url?: string;
    readonly disabled?: boolean;
}

export class ErrorMessageService {

    /**
     * Generate user-friendly error message from any error
     */
    static generateUserMessage(
        error: unknown,
        context: ErrorContext,
        originalUrl?: string
    ): UserErrorMessage {
        const recovery = ErrorRecoveryService.getRecoveryInfo(error);

        return {
            title: this.getErrorTitle(error, recovery),
            message: recovery.userMessage,
            actions: this.generateActions(recovery, originalUrl, context),
            severity: this.getErrorSeverity(error, recovery),
            canDismiss: true,
            autoRetry: recovery.canRetry ? {
                enabled: true,
                countdown: Math.floor(recovery.retryDelay._tag === "Millis" ? recovery.retryDelay.millis / 1000 : 3),
                maxAttempts: recovery.maxRetries
            } : undefined
        };
    }

    /**
     * Generate error message for article loading failures
     */
    static generateArticleErrorMessage(
        articleId: string,
        url: string,
        error: unknown,
        context: ErrorContext
    ): UserErrorMessage {
        const recovery = ErrorRecoveryService.getRecoveryInfo(error);

        const actions: ErrorAction[] = [
            {
                id: "retry",
                label: "Try Again",
                type: "primary",
                action: "retry",
                disabled: !recovery.canRetry
            },
            {
                id: "original",
                label: "Read Original",
                type: "secondary",
                action: "external_link",
                url: url
            }
        ];

        if (recovery.fallbackAction === "show_without_summary") {
            actions.unshift({
                id: "show_content",
                label: "Show Article",
                type: "primary",
                action: "fallback"
            });
        }

        // Always add dismiss action
        actions.push({
            id: "dismiss",
            label: "Dismiss",
            type: "secondary",
            action: "dismiss"
        });

        return {
            title: "Article Loading Failed",
            message: recovery.userMessage,
            actions,
            severity: recovery.canRetry ? "warning" : "error",
            canDismiss: true,
            autoRetry: recovery.canRetry ? {
                enabled: true,
                countdown: Math.floor(recovery.retryDelay._tag === "Millis" ? recovery.retryDelay.millis / 1000 : 3),
                maxAttempts: recovery.maxRetries
            } : undefined
        };
    }

    /**
     * Generate error message for feed loading failures
     */
    static generateFeedErrorMessage(
        feedName: string,
        error: unknown,
        context: ErrorContext
    ): UserErrorMessage {
        const recovery = ErrorRecoveryService.getRecoveryInfo(error);

        return {
            title: `${feedName} Unavailable`,
            message: recovery.userMessage,
            actions: [
                {
                    id: "retry",
                    label: "Retry Feed",
                    type: "primary",
                    action: "retry"
                },
                {
                    id: "dismiss",
                    label: "Continue",
                    type: "secondary",
                    action: "dismiss"
                }
            ],
            severity: "warning",
            canDismiss: true,
            autoRetry: {
                enabled: true,
                countdown: Math.floor(recovery.retryDelay._tag === "Millis" ? recovery.retryDelay.millis / 1000 : 10),
                maxAttempts: recovery.maxRetries
            }
        };
    }

    /**
     * Generate error message for memory issues
     */
    static generateMemoryErrorMessage(
        error: unknown,
        context: ErrorContext
    ): UserErrorMessage {
        const recovery = ErrorRecoveryService.getRecoveryInfo(error);

        const actions: ErrorAction[] = [
            {
                id: "clear_cache",
                label: "Clear Cache",
                type: "primary",
                action: "fallback"
            },
            {
                id: "refresh",
                label: "Refresh Page",
                type: "secondary",
                action: "external_link",
                url: (typeof window !== 'undefined' && window?.location?.href) || "/"
            }
        ];

        return {
            title: "Memory Low",
            message: recovery.userMessage,
            actions,
            severity: "critical",
            canDismiss: false,
            autoRetry: undefined
        };
    }

    /**
     * Generate progress message for loading states
     */
    static generateLoadingMessage(
        articleTitle: string,
        progress?: number,
        estimatedTime?: number
    ): UserErrorMessage {
        const progressText = progress ? ` (${Math.round(progress)}%)` : "";
        const timeText = estimatedTime ? ` • ~${estimatedTime}s remaining` : "";

        return {
            title: "Loading Article",
            message: `Loading "${articleTitle}"${progressText}${timeText}`,
            actions: [
                {
                    id: "cancel",
                    label: "Cancel",
                    type: "secondary",
                    action: "dismiss"
                }
            ],
            severity: "info",
            canDismiss: true
        };
    }

    /**
     * Generate success message for completed operations
     */
    static generateSuccessMessage(
        operation: string,
        details?: string
    ): UserErrorMessage {
        return {
            title: "Success",
            message: details || `${operation} completed successfully`,
            actions: [
                {
                    id: "dismiss",
                    label: "OK",
                    type: "primary",
                    action: "dismiss"
                }
            ],
            severity: "info",
            canDismiss: true
        };
    }

    private static getErrorTitle(error: unknown, recovery: ErrorRecoveryInfo): string {
        if (error instanceof Error) {
            switch (error.constructor.name) {
                case "ArticleError":
                    return "Article Loading Failed";
                case "HttpError":
                    return "Connection Error";
                case "FeedError":
                    return "Feed Unavailable";
                case "MemoryError":
                    return "Memory Low";
                case "DeduplicationError":
                    return "Request Processing";
                case "StreamingError":
                    return "Loading Error";
                case "CompressionError":
                    return "Processing Error";
                case "KVError":
                    return "Storage Error";
                case "AIError":
                    return "AI Processing Error";
                default:
                    return "Error Occurred";
            }
        }

        return "Unexpected Error";
    }

    private static getErrorSeverity(error: unknown, recovery: ErrorRecoveryInfo): "info" | "warning" | "error" | "critical" {
        if (error instanceof Error && error.constructor.name === "MemoryError") {
            return "critical";
        }

        if (recovery.canRetry) {
            return "warning";
        }

        return "error";
    }

    private static generateActions(
        recovery: ErrorRecoveryInfo,
        originalUrl?: string,
        context?: ErrorContext
    ): ErrorAction[] {
        const actions: ErrorAction[] = [];

        // Add retry action if possible
        if (recovery.canRetry) {
            actions.push({
                id: "retry",
                label: "Try Again",
                type: "primary",
                action: "retry"
            });
        }

        // Add fallback action if available
        if (recovery.fallbackAction) {
            switch (recovery.fallbackAction) {
                case "show_original_link":
                    if (originalUrl) {
                        actions.push({
                            id: "original",
                            label: "Read Original",
                            type: "secondary",
                            action: "external_link",
                            url: originalUrl
                        });
                    }
                    break;

                case "show_without_summary":
                    actions.push({
                        id: "show_content",
                        label: "Show Article",
                        type: "primary",
                        action: "fallback"
                    });
                    break;

                case "clear_cache_and_reload":
                    actions.push({
                        id: "clear_cache",
                        label: "Clear Cache",
                        type: "primary",
                        action: "fallback"
                    });
                    break;

                default:
                    actions.push({
                        id: "fallback",
                        label: "Continue",
                        type: "secondary",
                        action: "fallback"
                    });
            }
        }

        // Always add dismiss option
        actions.push({
            id: "dismiss",
            label: "Dismiss",
            type: "secondary",
            action: "dismiss"
        });

        return actions;
    }
}