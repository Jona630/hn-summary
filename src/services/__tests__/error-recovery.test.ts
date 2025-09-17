import { describe, it, expect, vi, beforeEach } from "vitest";
import { Effect, Duration } from "effect";
import { ErrorRecoveryService, ErrorContext } from "../error-recovery.js";
import { ArticleError, HttpError, FeedError, MemoryError } from "../errors.js";

describe("ErrorRecoveryService", () => {
    let mockContext: ErrorContext;

    beforeEach(() => {
        mockContext = {
            operation: "test_operation",
            timestamp: new Date(),
            sessionId: "test_session"
        };

        // Clear console.error mock
        vi.clearAllMocks();
        vi.spyOn(console, "error").mockImplementation(() => { });
    });

    describe("getRecoveryInfo", () => {
        it("should return correct recovery info for ArticleError fetch step", () => {
            const error = new ArticleError({
                url: "https://example.com/article",
                step: "fetch",
                message: "Network timeout"
            });

            const recovery = ErrorRecoveryService.getRecoveryInfo(error);

            expect(recovery.canRetry).toBe(true);
            expect(recovery.maxRetries).toBe(3);
            expect(recovery.fallbackAction).toBe("show_original_link");
            expect(recovery.userMessage).toContain("Unable to load article content");
            expect(recovery.actionableSteps).toContain("Try again in a few moments");
        });

        it("should return correct recovery info for ArticleError parse step", () => {
            const error = new ArticleError({
                url: "https://example.com/article",
                step: "parse",
                message: "Invalid HTML structure"
            });

            const recovery = ErrorRecoveryService.getRecoveryInfo(error);

            expect(recovery.canRetry).toBe(false);
            expect(recovery.maxRetries).toBe(0);
            expect(recovery.fallbackAction).toBe("show_original_link");
            expect(recovery.userMessage).toContain("article format isn't supported");
        });

        it("should return correct recovery info for HttpError 404", () => {
            const error = new HttpError({
                status: 404,
                url: "https://example.com/missing",
                message: "Not found"
            });

            const recovery = ErrorRecoveryService.getRecoveryInfo(error);

            expect(recovery.canRetry).toBe(false);
            expect(recovery.userMessage).toContain("no longer available");
            expect(recovery.actionableSteps).toContain("The article may have been moved or deleted");
        });

        it("should return correct recovery info for HttpError 500", () => {
            const error = new HttpError({
                status: 500,
                url: "https://example.com/error",
                message: "Internal server error"
            });

            const recovery = ErrorRecoveryService.getRecoveryInfo(error);

            expect(recovery.canRetry).toBe(true);
            expect(recovery.maxRetries).toBe(3);
            expect(recovery.userMessage).toContain("experiencing issues");
        });

        it("should return correct recovery info for MemoryError critical level", () => {
            const error = new MemoryError({
                level: "critical",
                message: "Memory exhausted",
                currentUsage: {
                    used: 950,
                    available: 1000,
                    percentage: 95
                }
            });

            const recovery = ErrorRecoveryService.getRecoveryInfo(error);

            expect(recovery.canRetry).toBe(false);
            expect(recovery.fallbackAction).toBe("clear_cache_and_reload");
            expect(recovery.userMessage).toContain("critically low");
        });

        it("should return generic recovery info for unknown errors", () => {
            const error = new Error("Unknown error");

            const recovery = ErrorRecoveryService.getRecoveryInfo(error);

            expect(recovery.canRetry).toBe(true);
            expect(recovery.maxRetries).toBe(1);
            expect(recovery.userMessage).toContain("unexpected error");
        });
    });

    describe("withRetry", () => {
        it("should retry operation on retryable errors", async () => {
            let attemptCount = 0;
            const operation = Effect.gen(function* () {
                attemptCount++;
                if (attemptCount < 3) {
                    yield* Effect.fail(new HttpError({
                        status: 500,
                        message: "Server error"
                    }));
                }
                return "success";
            });

            const result = await Effect.runPromise(
                ErrorRecoveryService.withRetry(operation, mockContext)
            );

            expect(result).toBe("success");
            expect(attemptCount).toBe(3);
        });

        it("should not retry on non-retryable errors", async () => {
            let attemptCount = 0;
            const operation = Effect.sync(() => {
                attemptCount++;
                throw new HttpError({
                    status: 404,
                    message: "Not found"
                });
            });

            await expect(
                Effect.runPromise(
                    ErrorRecoveryService.withRetry(operation, mockContext)
                )
            ).rejects.toThrow("Not found");

            expect(attemptCount).toBe(1);
        });

        it("should log errors during retry attempts", async () => {
            const consoleSpy = vi.spyOn(console, "error");

            const operation = Effect.fail(new HttpError({
                status: 500,
                message: "Server error"
            }));

            await expect(
                Effect.runPromise(
                    ErrorRecoveryService.withRetry(operation, mockContext)
                )
            ).rejects.toThrow();

            expect(consoleSpy).toHaveBeenCalled();
        });
    });

    describe("withGracefulDegradation", () => {
        it("should return fallback result when operation fails", async () => {
            const operation = Effect.fail(new FeedError({
                message: "Feed unavailable"
            }));

            const fallback = Effect.succeed("fallback_result");

            const result = await Effect.runPromise(
                ErrorRecoveryService.withGracefulDegradation(operation, fallback, mockContext)
            );

            expect(result).toBe("fallback_result");
        });

        it("should return operation result when successful", async () => {
            const operation = Effect.succeed("operation_result");
            const fallback = Effect.succeed("fallback_result");

            const result = await Effect.runPromise(
                ErrorRecoveryService.withGracefulDegradation(operation, fallback, mockContext)
            );

            expect(result).toBe("operation_result");
        });

        it("should log error before falling back", async () => {
            const consoleSpy = vi.spyOn(console, "error");

            const operation = Effect.fail(new FeedError({
                message: "Feed error"
            }));

            const fallback = Effect.succeed("fallback");

            await Effect.runPromise(
                ErrorRecoveryService.withGracefulDegradation(operation, fallback, mockContext)
            );

            expect(consoleSpy).toHaveBeenCalled();
        });
    });
});