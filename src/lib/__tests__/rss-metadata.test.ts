import { describe, it, expect } from "vitest";
import { Effect } from "effect";
import type { FeedEntry } from "@extractus/feed-extractor";
import {
    generateArticleId,
    processRSSEntry,
    extractRSSMetadata,
    rssMetadataService,
    type RSSMetadata,
} from "../rss-metadata";
import { FeedError } from "../../services/errors";

// Helper to run Effect programs in tests
const runEffect = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.runPromise(effect);

describe("RSS Metadata Service", () => {
    describe("generateArticleId", () => {
        it("should generate consistent SHA-256 hash for same URL", async () => {
            const url = "https://example.com/article";

            const id1 = await runEffect(generateArticleId(url));
            const id2 = await runEffect(generateArticleId(url));

            expect(id1).toBe(id2);
            expect(id1).toHaveLength(64); // SHA-256 produces 64 character hex string
            expect(id1).toMatch(/^[a-f0-9]{64}$/); // Should be valid hex
        });

        it("should generate different hashes for different URLs", async () => {
            const url1 = "https://example.com/article1";
            const url2 = "https://example.com/article2";

            const id1 = await runEffect(generateArticleId(url1));
            const id2 = await runEffect(generateArticleId(url2));

            expect(id1).not.toBe(id2);
        });

        it("should handle special characters in URLs", async () => {
            const url = "https://example.com/article?param=value&other=test#section";

            const id = await runEffect(generateArticleId(url));

            expect(id).toHaveLength(64);
            expect(id).toMatch(/^[a-f0-9]{64}$/);
        });

        it("should handle empty string", async () => {
            const id = await runEffect(generateArticleId(""));

            expect(id).toHaveLength(64);
            expect(id).toMatch(/^[a-f0-9]{64}$/);
        });
    });

    describe("processRSSEntry", () => {
        it("should process valid Hacker News entry", async () => {
            const entry: FeedEntry & { comments: string } = {
                title: "Test Article",
                link: "https://example.com/article",
                description: "Test description",
                published: "2024-01-01T00:00:00Z",
                comments: "https://news.ycombinator.com/item?id=123",
            };

            const result = await runEffect(processRSSEntry(entry, "hackernews"));

            expect(result.title).toBe("Test Article");
            expect(result.url).toBe("https://example.com/article");
            expect(result.description).toBe("Test description");
            expect(result.source).toBe("hackernews");
            expect(result.commentsUrl).toBe("https://news.ycombinator.com/item?id=123");
            expect(result.pubDate).toEqual(new Date("2024-01-01T00:00:00Z"));
            expect(result.id).toHaveLength(64);
        });

        it("should process valid The Verge entry", async () => {
            const entry: FeedEntry = {
                title: "The Verge Article",
                link: "https://theverge.com/article",
                description: "Verge description",
                published: "2024-01-02T12:00:00Z",
            };

            const result = await runEffect(processRSSEntry(entry, "theverge"));

            expect(result.title).toBe("The Verge Article");
            expect(result.url).toBe("https://theverge.com/article");
            expect(result.description).toBe("Verge description");
            expect(result.source).toBe("theverge");
            expect(result.commentsUrl).toBeUndefined();
            expect(result.pubDate).toEqual(new Date("2024-01-02T12:00:00Z"));
        });

        it("should handle entry without description", async () => {
            const entry: FeedEntry = {
                title: "Article Without Description",
                link: "https://example.com/no-desc",
            };

            const result = await runEffect(processRSSEntry(entry, "hackernews"));

            expect(result.title).toBe("Article Without Description");
            expect(result.url).toBe("https://example.com/no-desc");
            expect(result.description).toBeUndefined();
            expect(result.source).toBe("hackernews");
        });

        it("should handle entry without publication date", async () => {
            const entry: FeedEntry = {
                title: "Article Without Date",
                link: "https://example.com/no-date",
            };

            const result = await runEffect(processRSSEntry(entry, "theverge"));

            expect(result.title).toBe("Article Without Date");
            expect(result.pubDate).toBeUndefined();
        });

        it("should handle invalid publication date", async () => {
            const entry: FeedEntry = {
                title: "Article With Invalid Date",
                link: "https://example.com/invalid-date",
                published: "invalid-date-string",
            };

            const result = await runEffect(processRSSEntry(entry, "hackernews"));

            expect(result.title).toBe("Article With Invalid Date");
            expect(result.pubDate).toBeUndefined();
        });

        it("should fail when entry is missing required link", async () => {
            const entry: FeedEntry = {
                title: "Article Without Link",
                link: "", // Empty link
            };

            await expect(runEffect(processRSSEntry(entry, "hackernews")))
                .rejects.toThrow("RSS entry missing required link field");
        });

        it("should fail when entry is missing required title", async () => {
            const entry: FeedEntry = {
                title: "", // Empty title
                link: "https://example.com/no-title",
            };

            await expect(runEffect(processRSSEntry(entry, "theverge")))
                .rejects.toThrow("RSS entry missing required title field");
        });

        it("should handle missing link field", async () => {
            const entry = {
                title: "Article Without Link Field",
                // link field is missing entirely
            } as FeedEntry;

            await expect(runEffect(processRSSEntry(entry, "hackernews")))
                .rejects.toThrow("RSS entry missing required link field");
        });

        it("should handle missing title field", async () => {
            const entry = {
                link: "https://example.com/no-title-field",
                // title field is missing entirely
            } as FeedEntry;

            await expect(runEffect(processRSSEntry(entry, "theverge")))
                .rejects.toThrow("RSS entry missing required title field");
        });
    });

    describe("extractRSSMetadata", () => {
        it("should extract metadata from multiple valid entries", async () => {
            const entries: FeedEntry[] = [
                {
                    title: "First Article",
                    link: "https://example.com/first",
                    description: "First description",
                    published: "2024-01-01T00:00:00Z",
                },
                {
                    title: "Second Article",
                    link: "https://example.com/second",
                    description: "Second description",
                    published: "2024-01-02T00:00:00Z",
                },
            ];

            const results = await runEffect(extractRSSMetadata(entries, "hackernews"));

            expect(results).toHaveLength(2);
            expect(results[0].title).toBe("First Article");
            expect(results[1].title).toBe("Second Article");
            expect(results[0].source).toBe("hackernews");
            expect(results[1].source).toBe("hackernews");
        });

        it("should handle empty entries array", async () => {
            const results = await runEffect(extractRSSMetadata([], "theverge"));
            expect(results).toEqual([]);
        });

        it("should handle null/undefined entries", async () => {
            const results1 = await runEffect(extractRSSMetadata(null as any, "hackernews"));
            const results2 = await runEffect(extractRSSMetadata(undefined as any, "theverge"));

            expect(results1).toEqual([]);
            expect(results2).toEqual([]);
        });

        it("should filter out invalid entries and continue processing valid ones", async () => {
            const entries: FeedEntry[] = [
                {
                    title: "Valid Article",
                    link: "https://example.com/valid",
                    description: "Valid description",
                },
                {
                    title: "", // Invalid - empty title
                    link: "https://example.com/invalid1",
                },
                {
                    title: "Another Valid Article",
                    link: "https://example.com/valid2",
                },
                {
                    title: "Invalid Article",
                    link: "", // Invalid - empty link
                },
            ];

            const results = await runEffect(extractRSSMetadata(entries, "hackernews"));

            // Should only return the 2 valid entries
            expect(results).toHaveLength(2);
            expect(results[0].title).toBe("Valid Article");
            expect(results[1].title).toBe("Another Valid Article");
        });

        it("should handle mixed valid and invalid entries gracefully", async () => {
            const entries: FeedEntry[] = [
                {
                    title: "Good Article 1",
                    link: "https://example.com/good1",
                },
                {} as FeedEntry, // Completely invalid entry
                {
                    title: "Good Article 2",
                    link: "https://example.com/good2",
                },
            ];

            const results = await runEffect(extractRSSMetadata(entries, "theverge"));

            expect(results).toHaveLength(2);
            expect(results[0].title).toBe("Good Article 1");
            expect(results[1].title).toBe("Good Article 2");
        });

        it("should generate unique IDs for all entries", async () => {
            const entries: FeedEntry[] = [
                {
                    title: "Article 1",
                    link: "https://example.com/article1",
                },
                {
                    title: "Article 2",
                    link: "https://example.com/article2",
                },
                {
                    title: "Article 3",
                    link: "https://example.com/article3",
                },
            ];

            const results = await runEffect(extractRSSMetadata(entries, "hackernews"));

            expect(results).toHaveLength(3);

            const ids = results.map(r => r.id);
            const uniqueIds = new Set(ids);

            // All IDs should be unique
            expect(uniqueIds.size).toBe(3);

            // All IDs should be valid SHA-256 hashes
            ids.forEach(id => {
                expect(id).toHaveLength(64);
                expect(id).toMatch(/^[a-f0-9]{64}$/);
            });
        });
    });

    describe("rssMetadataService", () => {
        it("should provide all required service methods", () => {
            expect(rssMetadataService.extractMetadata).toBeDefined();
            expect(rssMetadataService.processEntry).toBeDefined();
            expect(rssMetadataService.generateId).toBeDefined();
        });

        it("should work with service interface", async () => {
            const entries: FeedEntry[] = [
                {
                    title: "Service Test Article",
                    link: "https://example.com/service-test",
                    description: "Testing service interface",
                },
            ];

            const results = await runEffect(
                rssMetadataService.extractMetadata(entries, "hackernews")
            );

            expect(results).toHaveLength(1);
            expect(results[0].title).toBe("Service Test Article");
            expect(results[0].source).toBe("hackernews");
        });

        it("should generate ID using service method", async () => {
            const url = "https://example.com/service-id-test";
            const id = await runEffect(rssMetadataService.generateId(url));

            expect(id).toHaveLength(64);
            expect(id).toMatch(/^[a-f0-9]{64}$/);
        });
    });

    describe("Edge cases and error handling", () => {
        it("should handle very long URLs", async () => {
            const longUrl = "https://example.com/" + "a".repeat(2000);
            const entry: FeedEntry = {
                title: "Long URL Article",
                link: longUrl,
            };

            const result = await runEffect(processRSSEntry(entry, "hackernews"));

            expect(result.url).toBe(longUrl);
            expect(result.id).toHaveLength(64);
        });

        it("should handle special characters in title", async () => {
            const entry: FeedEntry = {
                title: "Article with émojis 🚀 and spëcial chars & symbols!",
                link: "https://example.com/special-chars",
            };

            const result = await runEffect(processRSSEntry(entry, "theverge"));

            expect(result.title).toBe("Article with émojis 🚀 and spëcial chars & symbols!");
        });

        it("should handle very old and future dates", async () => {
            const entries: FeedEntry[] = [
                {
                    title: "Old Article",
                    link: "https://example.com/old",
                    published: "1990-01-01T00:00:00Z",
                },
                {
                    title: "Future Article",
                    link: "https://example.com/future",
                    published: "2030-12-31T23:59:59Z",
                },
            ];

            const results = await runEffect(extractRSSMetadata(entries, "hackernews"));

            expect(results).toHaveLength(2);
            expect(results[0].pubDate).toEqual(new Date("1990-01-01T00:00:00Z"));
            expect(results[1].pubDate).toEqual(new Date("2030-12-31T23:59:59Z"));
        });

        it("should handle malformed date strings gracefully", async () => {
            const entries: FeedEntry[] = [
                {
                    title: "Malformed Date 1",
                    link: "https://example.com/malformed1",
                    published: "not-a-date",
                },
                {
                    title: "Malformed Date 2",
                    link: "https://example.com/malformed2",
                    published: "2024-13-45T25:70:80Z", // Invalid date components
                },
            ];

            const results = await runEffect(extractRSSMetadata(entries, "theverge"));

            expect(results).toHaveLength(2);
            expect(results[0].pubDate).toBeUndefined();
            expect(results[1].pubDate).toBeUndefined();
        });
    });
});