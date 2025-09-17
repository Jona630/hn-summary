import { describe, it, expect } from "vitest";
import { Effect, TestContext, Layer } from "effect";
import {
    RequestDeduplication,
    RequestDeduplicationServiceLive,
    type RequestDeduplicationService
} from "../request-deduplication";
import { ArticleError } from "../errors";
import type { ArticleLoadResponse } from "../article-loader";

// Test utilities
const createMockArticleResponse = (articleId: string): ArticleLoadResponse => ({
    content: `<p>Content for article ${articleId}</p>`,
    summary: `Summary for article ${articleId}`,
    loadTime: 100,
    cached: false,
    metadata: {
        id: articleId,
        title: `Article ${articleId}`,
        url: `https://example.com/article/${articleId}`,
        source: "test" as any,
    },
});

const createSuccessFetcher = (articleId: string) =>
    (): Effect.Effect<ArticleLoadResponse, ArticleError> =>
        Effect.succeed(createMockArticleResponse(articleId));

const createFailingFetcher = (articleId: string, errorMessage: string = "Test error") =>
    (): Effect.Effect<ArticleLoadResponse, ArticleError> =>
        Effect.fail(new ArticleError({
            url: `https://example.com/article/${articleId}`,
            step: "fetch",
            message: errorMessage,
        }));

const createTestLayer = Layer.mergeAll(
    RequestDeduplicationServiceLive,
    TestContext.TestContext
);

const runTest = <A, E>(effect: Effect.Effect<A, E, RequestDeduplication>) =>
    Effect.runPromise(effect.pipe(Effect.provide(createTestLayer)));

describe("RequestDeduplicationService", () => {
    describe("basic functionality", () => {
        it("should create a new request for a new article", async () => {
            const program = Effect.gen(function* () {
                const service = yield* RequestDeduplication;
                const articleId = "article-1";
                const fetcher = createSuccessFetcher(articleId);

                const result = yield* service.getOrCreateRequest(articleId, fetcher);
                return result;
            });

            const result = await runTest(program);

            expect(result.metadata.id).toBe("article-1");
            expect(result.content).toContain("Content for article article-1");
            expect(result.cached).toBe(false);
        });

        it("should deduplicate concurrent requests for the same article", async () => {
            const program = Effect.gen(function* () {
                const service = yield* RequestDeduplication;
                const articleId = "article-2";
                let fetchCount = 0;

                const countingFetcher = (): Effect.Effect<ArticleLoadResponse, ArticleError> =>
                    Effect.gen(function* () {
                        fetchCount++;
                        return createMockArticleResponse(articleId);
                    });

                // Start multiple concurrent requests
                const request1 = service.getOrCreateRequest(articleId, countingFetcher);
                const request2 = service.getOrCreateRequest(articleId, countingFetcher);
                const request3 = service.getOrCreateRequest(articleId, countingFetcher);

                // Wait for all to complete
                const results = yield* Effect.all([request1, request2, request3]);
                return { results, fetchCount };
            });

            const { results, fetchCount } = await runTest(program);

            // All requests should return the same result
            expect(results).toHaveLength(3);
            expect(results[0].metadata.id).toBe("article-2");
            expect(results[1].metadata.id).toBe("article-2");
            expect(results[2].metadata.id).toBe("article-2");

            // But the fetcher should only be called once
            expect(fetchCount).toBe(1);
        });

        it("should handle failed requests correctly", async () => {
            const program = Effect.gen(function* () {
                const service = yield* RequestDeduplication;
                const articleId = "article-3";
                const errorMessage = "Network error";
                const fetcher = createFailingFetcher(articleId, errorMessage);

                return yield* service.getOrCreateRequest(articleId, fetcher);
            });

            await expect(runTest(program)).rejects.toThrow("Network error");
        });

        it("should allow multiple concurrent requests to fail together", async () => {
            const program = Effect.gen(function* () {
                const service = yield* RequestDeduplication;
                const articleId = "article-4";
                const errorMessage = "Shared failure";
                const fetcher = createFailingFetcher(articleId, errorMessage);

                const request1 = service.getOrCreateRequest(articleId, fetcher);
                const request2 = service.getOrCreateRequest(articleId, fetcher);

                // Both should fail with the same error
                const result1 = yield* Effect.either(request1);
                const result2 = yield* Effect.either(request2);

                return { result1, result2 };
            });

            const { result1, result2 } = await runTest(program);

            expect(result1._tag).toBe("Left");
            expect(result2._tag).toBe("Left");

            if (result1._tag === "Left" && result2._tag === "Left") {
                expect(result1.left.message).toContain("Shared failure");
                expect(result2.left.message).toContain("Shared failure");
            }
        });
    });

    describe("status tracking", () => {
        it("should return false for non-existent requests", async () => {
            const program = Effect.gen(function* () {
                const service = yield* RequestDeduplication;
                return yield* service.isRequestInProgress("non-existent");
            });

            const result = await runTest(program);
            expect(result).toBe(false);
        });

        it("should return null for non-existent request status", async () => {
            const program = Effect.gen(function* () {
                const service = yield* RequestDeduplication;
                return yield* service.getRequestStatus("non-existent");
            });

            const result = await runTest(program);
            expect(result).toBeNull();
        });
    });

    describe("cancellation", () => {
        it("should handle cancelling non-existent requests gracefully", async () => {
            const program = Effect.gen(function* () {
                const service = yield* RequestDeduplication;
                yield* service.cancelRequest("non-existent");
                return "success";
            });

            const result = await runTest(program);
            expect(result).toBe("success");
        });
    });

    describe("cleanup", () => {
        it("should return zero for no requests to clean", async () => {
            const program = Effect.gen(function* () {
                const service = yield* RequestDeduplication;
                return yield* service.cleanupOldRequests(1000);
            });

            const result = await runTest(program);
            expect(result).toBe(0);
        });
    });

    describe("statistics", () => {
        it("should return zero stats for empty service", async () => {
            const program = Effect.gen(function* () {
                const service = yield* RequestDeduplication;
                return yield* service.getStats();
            });

            const stats = await runTest(program);

            expect(stats.totalRequests).toBe(0);
            expect(stats.activeRequests).toBe(0);
            expect(stats.completedRequests).toBe(0);
            expect(stats.failedRequests).toBe(0);
            expect(stats.cancelledRequests).toBe(0);
        });

        it("should track completed requests", async () => {
            const program = Effect.gen(function* () {
                const service = yield* RequestDeduplication;

                // Complete a successful request
                yield* service.getOrCreateRequest("stats-1", createSuccessFetcher("stats-1"));

                return yield* service.getStats();
            });

            const stats = await runTest(program);

            expect(stats.totalRequests).toBeGreaterThan(0);
            expect(stats.completedRequests).toBeGreaterThan(0);
        });

        it("should track failed requests", async () => {
            const program = Effect.gen(function* () {
                const service = yield* RequestDeduplication;

                // Create a failed request
                yield* Effect.either(
                    service.getOrCreateRequest("stats-2", createFailingFetcher("stats-2"))
                );

                return yield* service.getStats();
            });

            const stats = await runTest(program);

            expect(stats.totalRequests).toBeGreaterThan(0);
            expect(stats.failedRequests).toBeGreaterThan(0);
        });
    });

    describe("high concurrency", () => {
        it("should handle multiple concurrent requests correctly", async () => {
            const program = Effect.gen(function* () {
                const service = yield* RequestDeduplication;
                const articleId = "concurrent-test";
                let fetchCount = 0;

                const countingFetcher = (): Effect.Effect<ArticleLoadResponse, ArticleError> =>
                    Effect.gen(function* () {
                        fetchCount++;
                        return createMockArticleResponse(articleId);
                    });

                // Create 10 concurrent requests
                const requests = Array.from({ length: 10 }, () =>
                    service.getOrCreateRequest(articleId, countingFetcher)
                );

                const results = yield* Effect.all(requests);
                return { results, fetchCount };
            });

            const { results, fetchCount } = await runTest(program);

            expect(results).toHaveLength(10);
            expect(fetchCount).toBe(1); // Only one actual fetch

            // All results should be identical
            const firstResult = results[0];
            results.forEach(result => {
                expect(result.metadata.id).toBe(firstResult.metadata.id);
                expect(result.content).toBe(firstResult.content);
            });
        });

        it("should handle mixed success and failure scenarios", async () => {
            const program = Effect.gen(function* () {
                const service = yield* RequestDeduplication;

                // Start successful request
                const successRequest = service.getOrCreateRequest(
                    "success-article",
                    createSuccessFetcher("success-article")
                );

                // Start failing request
                const failRequest = service.getOrCreateRequest(
                    "fail-article",
                    createFailingFetcher("fail-article", "Test failure")
                );

                const successResult = yield* Effect.either(successRequest);
                const failResult = yield* Effect.either(failRequest);

                return { successResult, failResult };
            });

            const { successResult, failResult } = await runTest(program);

            expect(successResult._tag).toBe("Right");
            expect(failResult._tag).toBe("Left");

            if (successResult._tag === "Right") {
                expect(successResult.right.metadata.id).toBe("success-article");
            }

            if (failResult._tag === "Left") {
                expect(failResult.left.message).toContain("Test failure");
            }
        });
    });
});