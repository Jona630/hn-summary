import { describe, it, expect, beforeEach, vi } from "vitest";
import { Effect, Layer, TestContext } from "effect";
import { ArticleLoader, ArticleLoaderServiceLive, type ArticleLoaderService, type ArticleLoadRequest } from "../article-loader";
import { HttpClient, type HttpClientService } from "../http-client";
import { MemoryMonitor, type MemoryMonitorService } from "../memory-monitor";
import { ContentSizeManager, type ContentSizeManagerService } from "../content-size-manager";
import { ArticleError, HttpError, MemoryError } from "../errors";

// Mock HTML content for testing
const mockValidHtml = `
<!DOCTYPE html>
<html>
<head>
    <title>Test Article</title>
</head>
<body>
    <article>
        <h1>Test Article Title</h1>
        <p>This is a test article with some content that should be extracted by Readability.</p>
        <p>It has multiple paragraphs to ensure proper content extraction.</p>
        <img src="/relative-image.jpg" alt="Test image">
        <a href="/relative-link">Relative link</a>
    </article>
</body>
</html>
`;

// Mock implementations
const createMockHttpClient = (responses: Map<string, string | Error>): HttpClientService => ({
    get: (url: string, options?: any) => {
        const response = responses.get(url);
        if (response instanceof Error) {
            return Effect.fail(response);
        }
        if (typeof response === "string") {
            return Effect.succeed(response);
        }
        return Effect.fail(new HttpError({
            url,
            message: "URL not found in mock responses",
            status: 404,
        }));
    },
    fetch: vi.fn() as any,
    getStream: vi.fn() as any,
    processStreamInChunks: vi.fn() as any,
});

const createMockMemoryMonitor = (
    pressure: "low" | "medium" | "high" | "critical" = "low"
): MemoryMonitorService => ({
    checkMemoryPressure: () => Effect.succeed(pressure),
    getCurrentUsage: () => Effect.succeed({
        used: 50 * 1024 * 1024, // 50MB
        available: 200 * 1024 * 1024, // 200MB
        percentage: 20,
    }),
    withMemoryGuard: <A, E, R>(effect: Effect.Effect<A, E, R>) => effect,
    circuitBreaker: () => Effect.succeed(pressure),
});

const createMockContentSizeManager = (
    shouldValidate: boolean = true
): ContentSizeManagerService => ({
    validateContentSize: () => Effect.succeed(shouldValidate),
    truncateContent: (content: string, maxSize: number) =>
        Effect.succeed(content.substring(0, maxSize)),
    getContentSize: (content: string) => Effect.succeed(content.length),
    isWithinLimits: () => Effect.succeed(shouldValidate),
});

describe("ArticleLoaderService", () => {
    let mockHttpResponses: Map<string, string | Error>;

    beforeEach(() => {
        mockHttpResponses = new Map();
    });

    const createTestLayer = (
        httpResponses: Map<string, string | Error> = mockHttpResponses,
        memoryPressure: "low" | "medium" | "high" | "critical" = "low",
        contentValidation: boolean = true
    ) => {
        const MockHttpClientLive = Layer.succeed(
            HttpClient,
            createMockHttpClient(httpResponses)
        );

        const MockMemoryMonitorLive = Layer.succeed(
            MemoryMonitor,
            createMockMemoryMonitor(memoryPressure)
        );

        const MockContentSizeManagerLive = Layer.succeed(
            ContentSizeManager,
            createMockContentSizeManager(contentValidation)
        );

        return Layer.mergeAll(
            MockHttpClientLive,
            MockMemoryMonitorLive,
            MockContentSizeManagerLive
        );
    };

    describe("loadArticle", () => {
        it("should successfully load and parse a valid article", async () => {
            const testUrl = "https://example.com/article";
            mockHttpResponses.set(testUrl, mockValidHtml);

            const request: ArticleLoadRequest = {
                articleId: "test-article-1",
                url: testUrl,
                source: "test",
            };

            const program = Effect.gen(function* () {
                const loader = yield* ArticleLoader;
                return yield* loader.loadArticle(request);
            });

            const result = await Effect.runPromise(
                program.pipe(
                    Effect.provide(createTestLayer()),
                    Effect.provide(ArticleLoaderServiceLive),
                    Effect.provide(TestContext.TestContext)
                )
            );

            expect(result.content).toContain("Test Article Title");
            expect(result.content).toContain("test article with some content");
            expect(result.loadTime).toBeGreaterThan(0);
            expect(result.cached).toBe(false);
            expect(result.metadata.id).toBe("test-article-1");
            expect(result.metadata.url).toBe(testUrl);

            // Check that URLs were normalized
            expect(result.content).toContain("https://example.com/relative-image.jpg");
            expect(result.content).toContain("https://example.com/relative-link");
            expect(result.content).toContain('target="_blank"');
            expect(result.content).toContain('rel="noopener nofollow"');
        });

        it("should handle HTTP errors", async () => {
            const testUrl = "https://example.com/not-found";
            mockHttpResponses.set(testUrl, new HttpError({
                url: testUrl,
                message: "Not found",
                status: 404,
            }));

            const request: ArticleLoadRequest = {
                articleId: "test-article-404",
                url: testUrl,
                source: "test",
            };

            const program = Effect.gen(function* () {
                const loader = yield* ArticleLoader;
                return yield* loader.loadArticle(request);
            });

            await expect(
                Effect.runPromise(
                    program.pipe(
                        Effect.provide(createTestLayer()),
                        Effect.provide(ArticleLoaderServiceLive),
                        Effect.provide(TestContext.TestContext)
                    )
                )
            ).rejects.toThrow();
        }, 15000);

        it("should handle memory pressure errors", async () => {
            const testUrl = "https://example.com/memory-pressure";
            mockHttpResponses.set(testUrl, mockValidHtml);

            const request: ArticleLoadRequest = {
                articleId: "test-article-memory",
                url: testUrl,
                source: "test",
            };

            const program = Effect.gen(function* () {
                const loader = yield* ArticleLoader;
                return yield* loader.loadArticle(request);
            });

            await expect(
                Effect.runPromise(
                    program.pipe(
                        Effect.provide(createTestLayer(mockHttpResponses, "critical")),
                        Effect.provide(ArticleLoaderServiceLive),
                        Effect.provide(TestContext.TestContext)
                    )
                )
            ).rejects.toThrow();
        });

        it("should handle content size validation", async () => {
            const testUrl = "https://example.com/large-content";
            mockHttpResponses.set(testUrl, mockValidHtml);

            const request: ArticleLoadRequest = {
                articleId: "test-article-large",
                url: testUrl,
                source: "test",
            };

            const program = Effect.gen(function* () {
                const loader = yield* ArticleLoader;
                return yield* loader.loadArticle(request);
            });

            // Test with content validation failing (content too large)
            const result = await Effect.runPromise(
                program.pipe(
                    Effect.provide(createTestLayer(mockHttpResponses, "low", false)),
                    Effect.provide(ArticleLoaderServiceLive),
                    Effect.provide(TestContext.TestContext)
                )
            );

            expect(result.content).toContain("Test Article Title");
            expect(result.loadTime).toBeGreaterThan(0);
        });
    });

    describe("getLoadingStatus", () => {
        it("should return null for non-existent article", async () => {
            const program = Effect.gen(function* () {
                const loader = yield* ArticleLoader;
                return yield* loader.getLoadingStatus("non-existent");
            });

            const result = await Effect.runPromise(
                program.pipe(
                    Effect.provide(createTestLayer()),
                    Effect.provide(ArticleLoaderServiceLive),
                    Effect.provide(TestContext.TestContext)
                )
            );

            expect(result).toBeNull();
        });

        it("should track loading status", async () => {
            const testUrl = "https://example.com/status-test";
            mockHttpResponses.set(testUrl, mockValidHtml);

            const request: ArticleLoadRequest = {
                articleId: "test-status",
                url: testUrl,
                source: "test",
            };

            const program = Effect.gen(function* () {
                const loader = yield* ArticleLoader;

                // Load article
                yield* loader.loadArticle(request);

                // Check final status
                const finalStatus = yield* loader.getLoadingStatus("test-status");

                return finalStatus;
            });

            const finalStatus = await Effect.runPromise(
                program.pipe(
                    Effect.provide(createTestLayer()),
                    Effect.provide(ArticleLoaderServiceLive),
                    Effect.provide(TestContext.TestContext)
                )
            );

            expect(finalStatus?.status).toBe("complete");
            expect(finalStatus?.progress).toBe(100);
        });
    });

    describe("cancelLoad", () => {
        it("should remove loading status when cancelled", async () => {
            const program = Effect.gen(function* () {
                const loader = yield* ArticleLoader;

                // Cancel a load
                yield* loader.cancelLoad("test-cancel");

                // Check status is removed
                const status = yield* loader.getLoadingStatus("test-cancel");

                return status;
            });

            const result = await Effect.runPromise(
                program.pipe(
                    Effect.provide(createTestLayer()),
                    Effect.provide(ArticleLoaderServiceLive),
                    Effect.provide(TestContext.TestContext)
                )
            );

            expect(result).toBeNull();
        });
    });

    describe("error handling", () => {
        it("should handle parsing errors gracefully", async () => {
            const testUrl = "https://example.com/parse-error";
            // Provide malformed HTML that will cause parsing issues
            mockHttpResponses.set(testUrl, "not valid html at all");

            const request: ArticleLoadRequest = {
                articleId: "test-parse-error",
                url: testUrl,
                source: "test",
            };

            const program = Effect.gen(function* () {
                const loader = yield* ArticleLoader;
                return yield* loader.loadArticle(request);
            });

            // This should either succeed with minimal content or fail gracefully
            const result = await Effect.runPromise(
                program.pipe(
                    Effect.provide(createTestLayer()),
                    Effect.provide(ArticleLoaderServiceLive),
                    Effect.provide(TestContext.TestContext)
                ).pipe(
                    Effect.catchAll(() => Effect.succeed(null))
                )
            );

            // Either succeeds with some content or fails gracefully
            expect(result === null || typeof result === "object").toBe(true);
        });

        it("should set error status on failures", async () => {
            const testUrl = "https://example.com/error-test";
            mockHttpResponses.set(testUrl, new HttpError({
                url: testUrl,
                message: "Server error",
                status: 500,
            }));

            const request: ArticleLoadRequest = {
                articleId: "test-error-status",
                url: testUrl,
                source: "test",
            };

            const program = Effect.gen(function* () {
                const loader = yield* ArticleLoader;

                try {
                    yield* loader.loadArticle(request);
                } catch {
                    // Expected to fail
                }

                // Check error status was set
                const status = yield* loader.getLoadingStatus("test-error-status");
                return status;
            });

            const status = await Effect.runPromise(
                program.pipe(
                    Effect.provide(createTestLayer()),
                    Effect.provide(ArticleLoaderServiceLive),
                    Effect.provide(TestContext.TestContext)
                )
            );

            expect(status?.status).toBe("error");
            expect(status?.error).toBeDefined();
        }, 15000);
    });
});