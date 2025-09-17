import { describe, it, expect, beforeEach } from "vitest";
import { ErrorMessageService } from "../error-messages.js";
import { ErrorContext } from "../error-recovery.js";
import { ArticleError, HttpError, FeedError, MemoryError } from "../errors.js";

describe("ErrorMessageService", () => {
    let mockContext: ErrorContext;

    beforeEach(() => {
        mockContext = {
            operation: "test_operation",
            timestamp: new Date(),
            sessionId: "test_session"
        };
    });

    describe("generateUserMessage", () => {
        it("should generate appropriate message for ArticleError", () => {
            const error = new ArticleError({
                url: "https://example.com/article",
                step: "fetch",
                message: "Network timeout"
            });

            const message = ErrorMessageService.generateUserMessage(
                error,
                mockContext,
                "https://example.com/article"
            );

            expect(message.title).toBe("Article Loading Failed");
            expect(message.severity).toBe("warning");
            expect(message.canDismiss).toBe(true);
            expect(message.autoRetry?.enabled).toBe(true);
            expect(message.actions).toHaveLength(3); // retry, original, dismiss
            expect(message.actions[0].action).toBe("retry");
            expect(message.actions[1].action).toBe("external_link");
        });

        it("should generate appropriate message for HttpError 404", () => {
            const error = new HttpError({
                status: 404,
                message: "Not found"
            });

            const message = ErrorMessageService.generateUserMessage(error, mockContext);

            expect(message.title).toBe("Connection Error");
            expect(message.severity).toBe("error");
            expect(message.autoRetry).toBeUndefined();
            expect(message.actions.some(action => action.action === "retry")).toBe(false);
        });

        it("should generate appropriate message for MemoryError", () => {
            const error = new MemoryError({
                level: "critical",
                message: "Memory exhausted",
                currentUsage: {
                    used: 950,
                    available: 1000,
                    percentage: 95
                }
            });

            const message = ErrorMessageService.generateUserMessage(error, mockContext);

            expect(message.title).toBe("Memory Low");
            expect(message.severity).toBe("critical");
            expect(message.canDismiss).toBe(true);
            expect(message.autoRetry).toBeUndefined();
        });
    });

    describe("generateArticleErrorMessage", () => {
        it("should generate specific article error message", () => {
            const error = new ArticleError({
                url: "https://example.com/article",
                step: "parse",
                message: "Invalid format"
            });

            const message = ErrorMessageService.generateArticleErrorMessage(
                "article_123",
                "https://example.com/article",
                error,
                mockContext
            );

            expect(message.title).toBe("Article Loading Failed");
            expect(message.actions).toHaveLength(3);
            expect(message.actions[0].label).toBe("Try Again");
            expect(message.actions[1].label).toBe("Read Original");
            expect(message.actions[1].url).toBe("https://example.com/article");
        });

        it("should include show content action for summarize errors", () => {
            const error = new ArticleError({
                url: "https://example.com/article",
                step: "summarize",
                message: "AI unavailable"
            });

            const message = ErrorMessageService.generateArticleErrorMessage(
                "article_123",
                "https://example.com/article",
                error,
                mockContext
            );

            expect(message.actions[0].label).toBe("Show Article");
            expect(message.actions[0].action).toBe("fallback");
        });
    });

    describe("generateFeedErrorMessage", () => {
        it("should generate feed-specific error message", () => {
            const error = new FeedError({
                message: "RSS feed unavailable"
            });

            const message = ErrorMessageService.generateFeedErrorMessage(
                "Hacker News",
                error,
                mockContext
            );

            expect(message.title).toBe("Hacker News Unavailable");
            expect(message.severity).toBe("warning");
            expect(message.autoRetry?.enabled).toBe(true);
            expect(message.actions).toHaveLength(2);
            expect(message.actions[0].label).toBe("Retry Feed");
        });
    });

    describe("generateMemoryErrorMessage", () => {
        it("should generate memory-specific error message", () => {
            const error = new MemoryError({
                level: "high",
                message: "Memory usage high",
                currentUsage: {
                    used: 800,
                    available: 1000,
                    percentage: 80
                }
            });

            const message = ErrorMessageService.generateMemoryErrorMessage(error, mockContext);

            expect(message.title).toBe("Memory Low");
            expect(message.severity).toBe("critical");
            expect(message.canDismiss).toBe(false);
            expect(message.actions).toHaveLength(2);
            expect(message.actions[0].label).toBe("Clear Cache");
            expect(message.actions[1].label).toBe("Refresh Page");
        });
    });

    describe("generateLoadingMessage", () => {
        it("should generate loading message with progress", () => {
            const message = ErrorMessageService.generateLoadingMessage(
                "Test Article",
                75,
                5
            );

            expect(message.title).toBe("Loading Article");
            expect(message.message).toContain("Test Article");
            expect(message.message).toContain("75%");
            expect(message.message).toContain("5s remaining");
            expect(message.severity).toBe("info");
            expect(message.actions[0].label).toBe("Cancel");
        });

        it("should generate loading message without progress", () => {
            const message = ErrorMessageService.generateLoadingMessage("Test Article");

            expect(message.message).toContain("Test Article");
            expect(message.message).not.toContain("%");
            expect(message.message).not.toContain("remaining");
        });
    });

    describe("generateSuccessMessage", () => {
        it("should generate success message", () => {
            const message = ErrorMessageService.generateSuccessMessage(
                "Article Load",
                "Article loaded successfully"
            );

            expect(message.title).toBe("Success");
            expect(message.message).toBe("Article loaded successfully");
            expect(message.severity).toBe("info");
            expect(message.canDismiss).toBe(true);
            expect(message.actions[0].label).toBe("OK");
        });
    });
});