import { describe, it, expect, beforeEach, vi } from "vitest";
import { Effect } from "effect";
import { ErrorMonitoringService } from "../error-monitoring.js";
import { ErrorContext } from "../error-recovery.js";
import { ArticleError, HttpError } from "../errors.js";

describe("ErrorMonitoringService", () => {
    let mockContext: ErrorContext;

    beforeEach(async () => {
        mockContext = {
            operation: "test_operation",
            timestamp: new Date(),
            sessionId: "test_session"
        };

        // Clear console warnings
        vi.spyOn(console, "warn").mockImplementation(() => { });

        // Clear all error logs before each test
        await Effect.runPromise(ErrorMonitoringService.clearOldLogs(0));
    });

    describe("logError", () => {
        it("should log error and return error ID", async () => {
            const error = new ArticleError({
                url: "https://example.com/article",
                step: "fetch",
                message: "Network error"
            });

            const errorId = await Effect.runPromise(
                ErrorMonitoringService.logError(error, mockContext, "major")
            );

            expect(errorId).toMatch(/^err_\d+_[a-z0-9]+$/);

            const recentErrors = await Effect.runPromise(
                ErrorMonitoringService.getRecentErrors(1)
            );

            expect(recentErrors).toHaveLength(1);
            expect(recentErrors[0].id).toBe(errorId);
            expect(recentErrors[0].error.type).toBe("ArticleError");
            expect(recentErrors[0].userImpact).toBe("major");
        });

        it("should handle string errors", async () => {
            const error = "Simple string error";

            const errorId = await Effect.runPromise(
                ErrorMonitoringService.logError(error, mockContext)
            );

            const recentErrors = await Effect.runPromise(
                ErrorMonitoringService.getRecentErrors(1)
            );

            expect(recentErrors[0].error.type).toBe("StringError");
            expect(recentErrors[0].error.message).toBe("Simple string error");
        });

        it("should handle unknown error types", async () => {
            const error = { custom: "object error" };

            await Effect.runPromise(
                ErrorMonitoringService.logError(error, mockContext)
            );

            const recentErrors = await Effect.runPromise(
                ErrorMonitoringService.getRecentErrors(1)
            );

            expect(recentErrors[0].error.type).toBe("UnknownError");
        });
    });

    describe("logRecoveryAttempt", () => {
        it("should log recovery attempt for existing error", async () => {
            const error = new HttpError({
                status: 500,
                message: "Server error"
            });

            const errorId = await Effect.runPromise(
                ErrorMonitoringService.logError(error, mockContext)
            );

            await Effect.runPromise(
                ErrorMonitoringService.logRecoveryAttempt(
                    errorId,
                    "retry_with_backoff",
                    true,
                    1500
                )
            );

            const recentErrors = await Effect.runPromise(
                ErrorMonitoringService.getRecentErrors(1)
            );

            expect(recentErrors[0].recovery).toHaveLength(1);
            expect(recentErrors[0].recovery[0].strategy).toBe("retry_with_backoff");
            expect(recentErrors[0].recovery[0].success).toBe(true);
            expect(recentErrors[0].recovery[0].duration).toBe(1500);
            expect(recentErrors[0].resolved).toBe(true);
        });

        it("should log failed recovery attempt", async () => {
            const error = new ArticleError({
                url: "https://example.com/article",
                step: "fetch",
                message: "Network error"
            });

            const errorId = await Effect.runPromise(
                ErrorMonitoringService.logError(error, mockContext)
            );

            await Effect.runPromise(
                ErrorMonitoringService.logRecoveryAttempt(
                    errorId,
                    "retry_attempt",
                    false,
                    2000,
                    "Still failing"
                )
            );

            const recentErrors = await Effect.runPromise(
                ErrorMonitoringService.getRecentErrors(1)
            );

            expect(recentErrors[0].recovery[0].success).toBe(false);
            expect(recentErrors[0].recovery[0].error).toBe("Still failing");
            expect(recentErrors[0].resolved).toBe(false);
        });
    });

    describe("markErrorResolved", () => {
        it("should mark error as resolved", async () => {
            const error = new ArticleError({
                url: "https://example.com/article",
                step: "fetch",
                message: "Network error"
            });

            const errorId = await Effect.runPromise(
                ErrorMonitoringService.logError(error, mockContext)
            );

            await Effect.runPromise(
                ErrorMonitoringService.markErrorResolved(errorId)
            );

            const recentErrors = await Effect.runPromise(
                ErrorMonitoringService.getRecentErrors(1)
            );

            expect(recentErrors[0].resolved).toBe(true);
        });
    });

    describe("getErrorMetrics", () => {
        it("should calculate error metrics correctly", async () => {
            // Log multiple errors
            const error1 = new ArticleError({
                url: "https://example.com/1",
                step: "fetch",
                message: "Error 1"
            });

            const error2 = new HttpError({
                status: 404,
                message: "Error 2"
            });

            const errorId1 = await Effect.runPromise(
                ErrorMonitoringService.logError(error1, mockContext, "major")
            );

            await Effect.runPromise(
                ErrorMonitoringService.logError(error2, mockContext, "minor")
            );

            // Log recovery attempts
            await Effect.runPromise(
                ErrorMonitoringService.logRecoveryAttempt(errorId1, "retry", true, 1000)
            );

            const metrics = await Effect.runPromise(
                ErrorMonitoringService.getErrorMetrics()
            );

            expect(metrics.totalErrors).toBe(2);
            expect(metrics.errorsByType.ArticleError).toBe(1);
            expect(metrics.errorsByType.HttpError).toBe(1);
            expect(metrics.errorsByOperation.test_operation).toBe(2);
            expect(metrics.recoverySuccessRate).toBe(1); // 1 successful out of 1 attempt
            expect(metrics.averageRecoveryTime).toBe(1000);
            expect(metrics.criticalErrors).toBe(0);
        });
    });

    describe("getUnresolvedErrors", () => {
        it("should return only unresolved errors", async () => {
            const error1 = new ArticleError({
                url: "https://example.com/1",
                step: "fetch",
                message: "Error 1"
            });

            const error2 = new ArticleError({
                url: "https://example.com/2",
                step: "fetch",
                message: "Error 2"
            });

            const errorId1 = await Effect.runPromise(
                ErrorMonitoringService.logError(error1, mockContext)
            );

            await Effect.runPromise(
                ErrorMonitoringService.logError(error2, mockContext)
            );

            // Resolve first error
            await Effect.runPromise(
                ErrorMonitoringService.markErrorResolved(errorId1)
            );

            const unresolved = await Effect.runPromise(
                ErrorMonitoringService.getUnresolvedErrors()
            );

            expect(unresolved).toHaveLength(1);
            expect(unresolved[0].error.message).toBe("Error 2");
        });
    });

    describe("clearOldLogs", () => {
        it("should clear logs older than specified hours", async () => {
            // Create an old timestamp (25 hours ago)
            const oldTimestamp = new Date(Date.now() - 25 * 3600000);

            const error = new ArticleError({
                url: "https://example.com/old",
                step: "fetch",
                message: "Old error"
            });

            // Mock the timestamp
            const originalDate = Date;
            global.Date = class extends Date {
                constructor() {
                    super();
                    return oldTimestamp;
                }
            } as any;

            await Effect.runPromise(
                ErrorMonitoringService.logError(error, mockContext)
            );

            // Restore Date
            global.Date = originalDate;

            const removedCount = await Effect.runPromise(
                ErrorMonitoringService.clearOldLogs(24)
            );

            expect(removedCount).toBe(1);

            const recentErrors = await Effect.runPromise(
                ErrorMonitoringService.getRecentErrors()
            );

            expect(recentErrors).toHaveLength(0);
        });
    });

    describe("exportErrorLogs", () => {
        it("should export error logs as JSON", async () => {
            const error = new ArticleError({
                url: "https://example.com/export",
                step: "fetch",
                message: "Export test error"
            });

            await Effect.runPromise(
                ErrorMonitoringService.logError(error, mockContext)
            );

            const exported = await Effect.runPromise(
                ErrorMonitoringService.exportErrorLogs()
            );

            const parsed = JSON.parse(exported);
            expect(Array.isArray(parsed)).toBe(true);
            expect(parsed).toHaveLength(1);
            expect(parsed[0].error.message).toBe("Export test error");
        });
    });
});