import { describe, it, expect } from "vitest";
import { Effect } from "effect";
import { getHackerNewsMetadataEffect } from "../hacker-news";
import { getTheVergeMetadataEffect } from "../the-verge";

// Helper to run Effect programs in tests
const runEffect = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.runPromise(effect);

describe("RSS Integration Tests", () => {
    describe("Hacker News Metadata Integration", () => {
        it("should fetch and extract Hacker News metadata", async () => {
            const metadata = await runEffect(getHackerNewsMetadataEffect);

            expect(Array.isArray(metadata)).toBe(true);
            expect(metadata.length).toBeGreaterThan(0);

            // Check first entry structure
            const firstEntry = metadata[0];
            expect(firstEntry).toHaveProperty("id");
            expect(firstEntry).toHaveProperty("title");
            expect(firstEntry).toHaveProperty("url");
            expect(firstEntry).toHaveProperty("source", "hackernews");

            // Validate ID format (SHA-256 hash)
            expect(firstEntry.id).toMatch(/^[a-f0-9]{64}$/);

            // Validate required fields
            expect(typeof firstEntry.title).toBe("string");
            expect(firstEntry.title.length).toBeGreaterThan(0);
            expect(typeof firstEntry.url).toBe("string");
            expect(firstEntry.url).toMatch(/^https?:\/\//);

            // Check for comments URL (Hacker News specific)
            if (firstEntry.commentsUrl) {
                expect(firstEntry.commentsUrl).toMatch(/^https?:\/\//);
            }
        }, 10000); // 10 second timeout for network request
    });

    describe("The Verge Metadata Integration", () => {
        it("should fetch and extract The Verge metadata", async () => {
            const metadata = await runEffect(getTheVergeMetadataEffect);

            expect(Array.isArray(metadata)).toBe(true);
            expect(metadata.length).toBeGreaterThan(0);

            // Check first entry structure
            const firstEntry = metadata[0];
            expect(firstEntry).toHaveProperty("id");
            expect(firstEntry).toHaveProperty("title");
            expect(firstEntry).toHaveProperty("url");
            expect(firstEntry).toHaveProperty("source", "theverge");

            // Validate ID format (SHA-256 hash)
            expect(firstEntry.id).toMatch(/^[a-f0-9]{64}$/);

            // Validate required fields
            expect(typeof firstEntry.title).toBe("string");
            expect(firstEntry.title.length).toBeGreaterThan(0);
            expect(typeof firstEntry.url).toBe("string");
            expect(firstEntry.url).toMatch(/^https?:\/\//);

            // The Verge should not have comments URL
            expect(firstEntry.commentsUrl).toBeUndefined();
        }, 10000); // 10 second timeout for network request
    });

    describe("Metadata Consistency", () => {
        it("should generate consistent IDs for same URLs across multiple calls", async () => {
            const metadata1 = await runEffect(getHackerNewsMetadataEffect);
            const metadata2 = await runEffect(getHackerNewsMetadataEffect);

            expect(metadata1.length).toBe(metadata2.length);

            // Compare IDs for same URLs
            for (let i = 0; i < Math.min(metadata1.length, metadata2.length); i++) {
                if (metadata1[i].url === metadata2[i].url) {
                    expect(metadata1[i].id).toBe(metadata2[i].id);
                }
            }
        }, 15000);

        it("should have unique IDs for different articles", async () => {
            const hnMetadata = await runEffect(getHackerNewsMetadataEffect);
            const vergeMetadata = await runEffect(getTheVergeMetadataEffect);

            const allIds = [
                ...hnMetadata.map(m => m.id),
                ...vergeMetadata.map(m => m.id)
            ];

            const uniqueIds = new Set(allIds);

            // All IDs should be unique (assuming no duplicate URLs between sources)
            expect(uniqueIds.size).toBe(allIds.length);
        }, 15000);
    });

    describe("Performance Comparison", () => {
        it("should be faster than full article processing", async () => {
            const startTime = Date.now();
            const metadata = await runEffect(getHackerNewsMetadataEffect);
            const metadataTime = Date.now() - startTime;

            expect(metadata.length).toBeGreaterThan(0);

            // Metadata extraction should be very fast (under 5 seconds)
            expect(metadataTime).toBeLessThan(5000);

            console.log(`Metadata extraction took ${metadataTime}ms for ${metadata.length} articles`);
        }, 10000);
    });
});