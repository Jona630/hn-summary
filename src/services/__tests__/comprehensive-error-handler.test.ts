import { describe, it, expect, beforeEach, vi } from "vitest";
import { Effect, Duration } from "effect";
import { ComprehensiveErrorHandler } from "../comprehensive-error-handler.js";
import { ErrorContext } from "../error-recovery.js";
import { ArticleError, HttpError, FeedError } from "../errors.js";

describe("ComprehensiveErrorHandler", () => {
    let mockContext: ErrorContext;

    beforeEach(() => {
        mockContext = {
            operation: "test_operation",
            timestamp: new Date(),
            sessionId: "test_session"
        };

        // Mock console methods
        vi.spyOn(console, "error").mockImplementation(() => { });
        vi.spyOn(console, "warn").mockImplementation(() => { });
    });

    describe("handleOperation", () => {
        it("should return success result for successful operation", async () => {
            const operation = Effect.succeed("test_result");

            const result = await Effect.runPromise(
                ComprehensiveErrorHandler.handleOperation(operation, mockContext)
            );

            expect(result.success).toBe(true);
            expect(result.data).toBe("test_result");
            expect(result.error).toBeUndefined();
            expect(result.recoveryAttempts).toBe(1);
        });

        it("should return error result for failed operation", async () => {
            const error = new ArticleError({
                url: "https://example.com/article",
                step: "fetch",
                message: "Network error"
            });

            const operation = Effect.fail(error);

            const result = await Effect.runPromise(
                ComprehensiveErrorHandler.handleOperation(operation, mockContext)
            );

            expect(result.success).toBe(false);
            expect(result.error).toBe(error);
            expect(result.userMessage).toBeDefined();
            expect(result.userMessage?.title).toBe("Article Loading Failed");
            expect(result.errorId).toMatch(/^err_\d+_[a-z0-9]+$/);
        });

        it("should retry retryable operations", async () => {
            let attemptCount = 0;
            const operation = Effect.gen(function* () {
                attemptCount++;
                if (attemptCount < 3) {
                    yield* Effect.fail(new HttpError({
                        status: 500,
                        message: "Server error"
                    }));
                }
                return "success_after_retry";
            });

            const result = await Effect.runPromise(
                ComprehensiveErrorHandler.handleOperation(operation, mockContext, {
                    enableAutoRetry: true,
                    enableMonitoring: true,
                    enableUserNotification: true,
                    maxRetryAttempts: 3
                })
            );

            expect(result.success).toBe(true);
            expect(result.data).toBe("success_after_retry");
            expect(attemptCount).toBe(3);
            expect(result.recoveryAttempts).toBeGreaterThan(0);
        });

        it("should not retry non-retryable operations", async () => {
            let attemptCount = 0;
            const operation = Effect.gen(function* () {
                attemptCount++;
                yield* Effect.fail(new HttpError({
                    status: 404,
                    message: "Not found"
                }));
            });

            const result = await Effect.runPromise(
                ComprehensiveErrorHandler.handleOperation(operation, mockContext)
            );

            expect(result.success).toBe(false);
            expect(attemptCount).toBe(1);
        });

        it("should disable features based on options", async () => {
            const operation = Effect.fail(new ArticleError({
                url: "https://example.com/article",
                step: "fetch",
                message: "Network error"
            }));

            const result = await Effect.runPromise(
                ComprehensiveErrorHandler.handleOperation(operation, mockContext, {
                    enableAutoRetry: false,
                    enableMonitoring: false,
                    enableUserNotification: false
                })
            );

            expect(result.success).toBe(false);
            expect(result.userMessage).toBeUndefined();
            expect(result.errorId).toBeUndefined();
        });
    });

    describe("handleArticleLoad", () => {
        it("should enhance context with article information", async () => {
            const operation = Effect.succeed("article_content");

            const result = await Effect.runPromise(
                ComprehensiveErrorHandler.handleArticleLoad(
                    "article_123",
                    "https://example.com/article",
                    operation,
                    mockContext
                )
            );

            expect(result.success).toBe(true);
            expect(result.data).toBe("article_content");
        });

        it("should generate article-specific error messages", async () => {
            const error = new ArticleError({
                url: "https://example.com/article",
                step: "parse",
                message: "Invalid format"
            });

            const operation = Effect.fail(error);

            const result = await Effect.runPromise(
                ComprehensiveErrorHandler.handleArticleLoad(
                    "article_123",
                    "https://example.com/article",
                    operation,
                    mockContext
                )
            );

            expect(result.success).toBe(false);
            expect(result.userMessage?.title).toBe("Article Loading Failed");
            expect(result.userMessage?.actions.some(a => a.url === "https://example.com/article")).toBe(true);
        });
    });

    describe("handleFeedLoad", () => {
        it("should use fallback when operation fails", async () => {
            const operation = Effect.fail(new FeedError({
                message: "Feed unavailable"
            }));

            const fallback = Effect.succeed("cached_feed_data");

            const result = await Effect.runPromise(
                ComprehensiveErrorHandler.handleFeedLoad(
                    "Hacker News",
                    operation,
                    fallback,
                    mockContext
                )
            );

            expect(result.success).toBe(true);
            expect(result.data).toBe("cached_feed_data");
        });

        it("should return operation result when successful", async () => {
            const operation = Effect.succeed("fresh_feed_data");
            const fallback = Effect.succeed("cached_feed_data");

            const result = await Effect.runPromise(
                ComprehensiveErrorHandler.handleFeedLoad(
                    "Hacker News",
                    operation,
                    fallback,
                    mockContext
                )
            );

            expect(result.success).toBe(true);
            expect(result.data).toBe("fresh_feed_data");
        });
    });

    describe("createFallbackChain", () => {
        it("should try strategies in order until one succeeds", async () => {
            const strategies = [
                {
                    name: "primary",
                    operation: Effect.fail(new Error("Primary failed"))
                },
                {
                    name: "secondary",
                    operation: Effect.fail(new Error("Secondary failed"))
                },
                {
                    name: "tertiary",
                    operation: Effect.succeed("tertiary_success")
                }
            ];

            const result = await Effect.runPromise(
                ComprehensiveErrorHandler.createFallbackChain(strategies, mockContext)
            );

            expect(result.success).toBe(true);
            expect(result.data).toBe("tertiary_success");
            expect(result.recoveryAttempts).toBe(3);
        });

        it("should fail if all strategies fail", async () => {
            const strategies = [
                {
                    name: "primary",
                    operation: Effect.fail(new Error("Primary failed"))
                },
                {
                    name: "secondary",
                    operation: Effect.fail(new Error("Secondary failed"))
                }
            ];

            const result = await Effect.runPromise(
                ComprehensiveErrorHandler.createFallbackChain(strategies, mockContext)
            );

            expect(result.success).toBe(false);
            expect(result.recoveryAttempts).toBe(2);
            expect(result.userMessage).toBeDefined();
        });

        it("should respect strategy conditions", async () => {
            const strategies = [
                {
                    name: "conditional",
                    operation: Effect.fail(new HttpError({ status: 404, message: "Not found" })),
                    condition: (error: unknown) => error instanceof HttpError && error.status === 500
                },
                {
                    name: "fallback",
                    operation: Effect.succeed("fallback_success")
                }
            ];

            const result = await Effect.runPromise(
                ComprehensiveErrorHandler.createFallbackChain(strategies, mockContext)
            );

            expect(result.success).toBe(true);
            expect(result.data).toBe("fallback_success");
            expect(result.recoveryAttempts).toBe(2);
        });
    });

    describe("handleBatchOperation", () => {
        it("should succeed when enough operations succeed", async () => {
            const operations = [
                { id: "op1", operation: Effect.succeed("result1") },
                { id: "op2", operation: Effect.succeed("result2") },
                { id: "op3", operation: Effect.fail(new Error("Failed")) }
            ];

            const result = await Effect.runPromise(
                ComprehensiveErrorHandler.handleBatchOperation(
                    operations,
                    mockContext,
                    0.5 // Allow 50% failures
                )
            );

            expect(result.success).toBe(true);
            expect(result.data).toEqual(["result1", "result2"]);
        });

        it("should fail when too many operations fail", async () => {
            const operations = [
                { id: "op1", operation: Effect.fail(new Error("Failed 1")) },
                { id: "op2", operation: Effect.fail(new Error("Failed 2")) },
                { id: "op3", operation: Effect.succeed("result3") }
            ];

            const result = await Effect.runPromise(
                ComprehensiveErrorHandler.handleBatchOperation(
                    operations,
                    mockContext,
                    0.5 // Allow 50% failures
                )
            );

            expect(result.success).toBe(false);
            expect(result.error?.message).toContain("2/3 operations failed");
        });
    });
});