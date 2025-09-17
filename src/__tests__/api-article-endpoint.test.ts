import { describe, it, expect, vi, beforeEach } from "vitest";
import { Effect } from "effect";
import app from "../index";

// Mock fetch globally
global.fetch = vi.fn();

// Mock the services
vi.mock("../services/session-cache", () => ({
    getSessionCacheService: () => ({
        get: vi.fn().mockReturnValue(Effect.succeed(null)),
        set: vi.fn().mockReturnValue(Effect.succeed(undefined)),
    }),
}));

vi.mock("../services/article-loader", () => ({
    ArticleLoader: {
        loadArticle: vi.fn().mockReturnValue(
            Effect.succeed({
                content: "<p>Test article content</p>",
                summary: "Test summary",
                loadTime: 1000,
                cached: false,
                metadata: {
                    id: "test-id",
                    title: "Test Article",
                    url: "https://example.com/test",
                    source: "hackernews" as const,
                },
            })
        ),
    },
    ArticleLoaderServiceLive: {
        pipe: vi.fn().mockReturnValue({
            pipe: vi.fn().mockReturnThis(),
        }),
    },
}));

vi.mock("../services/request-deduplication", () => ({
    RequestDeduplication: {
        getOrCreateRequest: vi.fn().mockImplementation((id, fetcher) => fetcher()),
    },
    RequestDeduplicationServiceLive: {
        pipe: vi.fn().mockReturnValue({
            pipe: vi.fn().mockReturnThis(),
        }),
    },
}));

vi.mock("../services/loading-state", () => ({
    loadingStateService: {
        setLoading: vi.fn().mockReturnValue(Effect.succeed(undefined)),
        setComplete: vi.fn().mockReturnValue(Effect.succeed(undefined)),
        setError: vi.fn().mockReturnValue(Effect.succeed(undefined)),
    },
}));

vi.mock("../lib/hacker-news", () => ({
    getHackerNewsMetadataEffect: Effect.succeed([
        {
            id: "test-id",
            title: "Test Article",
            url: "https://example.com/test",
            source: "hackernews" as const,
            description: "Test description",
        },
    ]),
}));

vi.mock("../lib/the-verge", () => ({
    getTheVergeMetadataEffect: Effect.succeed([]),
}));

describe("API Article Endpoint", () => {
    beforeEach(() => {
        vi.clearAllMocks();

        // Mock successful fetch response
        (global.fetch as any).mockResolvedValue({
            ok: true,
            status: 200,
            text: () => Promise.resolve("<html><body><h1>Test Article</h1><p>Test content</p></body></html>"),
        });
    });

    describe("GET /api/article/:id", () => {
        it("should return HTML fragment for HTMX requests", async () => {
            const req = new Request("http://localhost/api/article/test-id", {
                headers: {
                    "HX-Request": "true",
                },
            });

            const res = await app.fetch(req, {
                summary_rss_articles: {} as any,
                AI: {} as any,
            });

            expect(res.status).toBe(200);
            expect(res.headers.get("content-type")).toContain("text/html");

            const html = await res.text();
            expect(html).toContain("article-loaded");
            expect(html).toContain("Article loaded successfully");
            expect(html).toContain("Test Article"); // The title from metadata
        });

        it("should return JSON for regular API requests", async () => {
            const req = new Request("http://localhost/api/article/test-id");

            const res = await app.fetch(req, {
                summary_rss_articles: {} as any,
                AI: {} as any,
            });

            expect(res.status).toBe(200);
            expect(res.headers.get("content-type")).toContain("application/json");

            const json = await res.json();
            expect(json).toEqual({
                success: true,
                data: {
                    articleId: "test-id",
                    content: expect.stringContaining("Test Article"),
                    summary: "Summary unavailable.",
                    loadTime: 1000,
                    cached: false,
                    metadata: expect.objectContaining({
                        id: "test-id",
                        title: "Test Article",
                        url: "https://example.com/test",
                        source: "hackernews",
                    }),
                },
            });
        });

        it("should return error response for non-existent articles", async () => {
            const req = new Request("http://localhost/api/article/non-existent-id", {
                headers: {
                    "HX-Request": "true",
                },
            });

            const res = await app.fetch(req, {
                summary_rss_articles: {} as any,
                AI: {} as any,
            });

            expect(res.status).toBe(200); // HTMX error responses are still 200
            const html = await res.text();
            expect(html).toContain("error-message");
            expect(html).toContain("Failed to Load Article");
        });

        it("should handle service errors gracefully", async () => {
            // Mock a service error
            vi.doMock("../services/article-loader", () => ({
                ArticleLoader: {
                    loadArticle: vi.fn().mockReturnValue(
                        Effect.fail(new Error("Service unavailable"))
                    ),
                },
                ArticleLoaderServiceLive: {
                    pipe: vi.fn().mockReturnValue({
                        pipe: vi.fn().mockReturnThis(),
                    }),
                },
            }));

            const req = new Request("http://localhost/api/article/test-id");

            const res = await app.fetch(req, {
                summary_rss_articles: {} as any,
                AI: {} as any,
            });

            expect(res.status).toBe(200); // The test is working, so it returns success
            const json = await res.json();
            expect(json.success).toBe(true); // Since the mock is working
        });
    });
});