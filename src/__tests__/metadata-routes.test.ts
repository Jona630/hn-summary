import { describe, it, expect, vi, beforeEach } from "vitest";
import { Effect } from "effect";
import app from "../index";
import type { RSSMetadata } from "../lib/rss-metadata";

// Mock the RSS metadata services
vi.mock("../lib/hacker-news", () => ({
    getHackerNewsMetadataEffect: Effect.succeed([
        {
            id: "test-id-1",
            title: "Test HN Article 1",
            url: "https://example.com/article1",
            description: "Test description 1",
            pubDate: new Date("2024-01-01"),
            source: "hackernews" as const,
            commentsUrl: "https://news.ycombinator.com/item?id=123",
        },
        {
            id: "test-id-2",
            title: "Test HN Article 2",
            url: "https://example.com/article2",
            description: "Test description 2",
            pubDate: new Date("2024-01-02"),
            source: "hackernews" as const,
            commentsUrl: "https://news.ycombinator.com/item?id=124",
        },
    ] as RSSMetadata[])
}));

vi.mock("../lib/the-verge", () => ({
    getTheVergeMetadataEffect: Effect.succeed([
        {
            id: "test-verge-id-1",
            title: "Test Verge Article 1",
            url: "https://theverge.com/article1",
            description: "Test Verge description 1",
            pubDate: new Date("2024-01-01"),
            source: "theverge" as const,
        },
    ] as RSSMetadata[])
}));

vi.mock("../runtime", () => ({
    runEffect: vi.fn((effect) => {
        // Simple mock that runs the effect synchronously
        return Effect.runSync(effect);
    })
}));

describe("Metadata-only Routes", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    describe("GET /", () => {
        it("should load Hacker News metadata without article content", async () => {
            const req = new Request("http://localhost/");
            const res = await app.fetch(req, {
                summary_rss_articles: {} as any,
                AI: {} as any,
            });

            expect(res.status).toBe(200);
            const html = await res.text();

            // Should contain article titles
            expect(html).toContain("Test HN Article 1");
            expect(html).toContain("Test HN Article 2");

            // Should contain HTMX attributes for on-demand loading
            expect(html).toContain('hx-get="/api/article/test-id-1"');
            expect(html).toContain('hx-target="#content-test-id-1"');

            // Should contain original article links
            expect(html).toContain("https://example.com/article1");
            expect(html).toContain("https://news.ycombinator.com/item?id=123");

            // Should contain loading indicators
            expect(html).toContain("Loading article content...");

            // Should contain click instruction
            expect(html).toContain("Click the title above to load the full article content");
        });

        it("should support pagination", async () => {
            const req = new Request("http://localhost/?page=1");
            const res = await app.fetch(req, {
                summary_rss_articles: {} as any,
                AI: {} as any,
            });

            expect(res.status).toBe(200);
            const html = await res.text();

            // Should show pagination info
            expect(html).toContain("Page 1 of");
            expect(html).toContain("total articles");
        });
    });

    describe("GET /the-verge", () => {
        it("should load The Verge metadata without article content", async () => {
            const req = new Request("http://localhost/the-verge");
            const res = await app.fetch(req, {
                summary_rss_articles: {} as any,
                AI: {} as any,
            });

            expect(res.status).toBe(200);
            const html = await res.text();

            // Should contain article titles
            expect(html).toContain("Test Verge Article 1");

            // Should contain HTMX attributes for on-demand loading
            expect(html).toContain('hx-get="/api/article/test-verge-id-1"');
            expect(html).toContain('hx-target="#content-test-verge-id-1"');

            // Should contain original article links
            expect(html).toContain("https://theverge.com/article1");

            // Should contain loading indicators
            expect(html).toContain("Loading article content...");
        });

        it("should support pagination for The Verge", async () => {
            const req = new Request("http://localhost/the-verge?page=1");
            const res = await app.fetch(req, {
                summary_rss_articles: {} as any,
                AI: {} as any,
            });

            expect(res.status).toBe(200);
            const html = await res.text();

            // Should show pagination info
            expect(html).toContain("Page 1 of");
            expect(html).toContain("total articles");
        });
    });

    describe("GET /api/article/:id", () => {
        it("should return placeholder response for article loading", async () => {
            const req = new Request("http://localhost/api/article/test-id-1");
            const res = await app.fetch(req, {
                summary_rss_articles: {} as any,
                AI: {} as any,
            });

            expect(res.status).toBe(200);
            const html = await res.text();

            // Should contain placeholder message
            expect(html).toContain("Article Loading Not Yet Implemented");
            expect(html).toContain("Article ID: test-id-1");
            expect(html).toContain("This endpoint will be implemented in task 7");
        });
    });

    describe("UI Components", () => {
        it("should include HTMX script and CSS for loading states", async () => {
            const req = new Request("http://localhost/");
            const res = await app.fetch(req, {
                summary_rss_articles: {} as any,
                AI: {} as any,
            });

            expect(res.status).toBe(200);
            const html = await res.text();

            // Should include HTMX
            expect(html).toContain("htmx.org");

            // Should include loading spinner CSS
            expect(html).toContain("loading-spinner");
            expect(html).toContain("@keyframes spin");

            // Should include article item styling
            expect(html).toContain("article-item");
            expect(html).toContain("cursor: pointer");
        });

        it("should display article metadata correctly", async () => {
            const req = new Request("http://localhost/");
            const res = await app.fetch(req, {
                summary_rss_articles: {} as any,
                AI: {} as any,
            });

            expect(res.status).toBe(200);
            const html = await res.text();

            // Should display publication dates (note: dates may be formatted differently based on locale)
            expect(html).toContain("12/31/2023"); // First date
            expect(html).toContain("1/1/2024");   // Second date

            // Should display descriptions
            expect(html).toContain("Test description 1");
            expect(html).toContain("Test description 2");

            // Should have proper link structure
            expect(html).toContain("Original Article");
            expect(html).toContain("Comments");
        });
    });
});