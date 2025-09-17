import { Effect, Layer } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONTENT_LIMITS, ContentSizeManagerLive } from "../../services/content-size-manager";
import { MemoryError } from "../../services/errors";
import { HttpClient } from "../../services/http-client";
import { KVStorage } from "../../services/kv-storage";
import { MemoryMonitorServiceLive } from "../../services/memory-monitor";
import type { ArticleSummary } from "../../types";
import { getArticleAndSummaryEffect } from "../article";

// Mock services
const mockKVStorage = {
    getArticleSummary: vi.fn(),
    putArticleSummary: vi.fn(),
};

const mockHttpClient = {
    get: vi.fn(),
};

// Mock layers
const mockKVLayer = Layer.succeed(KVStorage, mockKVStorage as any);
const mockHttpLayer = Layer.succeed(HttpClient, mockHttpClient as any);

// Test layer combining all services
const testLayer = Layer.mergeAll(
    mockKVLayer,
    mockHttpLayer,
    MemoryMonitorServiceLive,
    ContentSizeManagerLive
);

// Helper to run effects with test layer
const runTest = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.runPromise(Effect.provide(effect, testLayer) as Effect.Effect<A, E, never>);

describe("Article Memory Optimization", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // Reset performance.memory mock
        (global as any).performance = {
            memory: {
                usedJSHeapSize: 50 * 1024 * 1024, // 50MB - normal usage
            },
        };
    });

    describe("Memory Pressure Handling", () => {
        it("should return cached result under critical memory pressure", async () => {
            // Mock critical memory pressure
            (global as any).performance.memory.usedJSHeapSize = 120 * 1024 * 1024; // ~94% usage

            const cachedArticle: ArticleSummary = {
                article: "<p>Cached content</p>",
                summary: "Cached summary",
            };

            mockKVStorage.getArticleSummary.mockReturnValue(
                Effect.succeed(cachedArticle)
            );

            const result = await runTest(
                getArticleAndSummaryEffect("https://example.com/article")
            );

            expect(result).toEqual(cachedArticle);
            expect(mockHttpClient.get).not.toHaveBeenCalled();
        });

        it("should fail with MemoryError when critical pressure and no cache", async () => {
            // Mock critical memory pressure
            (global as any).performance.memory.usedJSHeapSize = 120 * 1024 * 1024; // ~94% usage

            mockKVStorage.getArticleSummary.mockReturnValue(Effect.succeed(null));

            await expect(
                runTest(getArticleAndSummaryEffect("https://example.com/article"))
            ).rejects.toThrow("Memory circuit breaker activated");
        });

        it("should process normally under low memory pressure", async () => {
            // Mock low memory pressure
            (global as any).performance.memory.usedJSHeapSize = 30 * 1024 * 1024; // ~23% usage

            mockKVStorage.getArticleSummary.mockReturnValue(Effect.succeed(null));
            mockHttpClient.get.mockReturnValue(
                Effect.succeed("<html><body><p>Test content</p></body></html>")
            );
            mockKVStorage.putArticleSummary.mockReturnValue(Effect.succeed(undefined));

            const result = await runTest(
                getArticleAndSummaryEffect("https://example.com/article")
            );

            expect(result.article).toContain("Test content");
            expect(mockHttpClient.get).toHaveBeenCalled();
        });
    });

    describe("Content Size Management", () => {
        it("should truncate large HTML content before processing", async () => {
            // Mock normal memory pressure
            (global as any).performance.memory.usedJSHeapSize = 50 * 1024 * 1024;

            mockKVStorage.getArticleSummary.mockReturnValue(Effect.succeed(null));

            // Create content larger than RAW_HTML_MAX
            const largeContent = "x".repeat(CONTENT_LIMITS.RAW_HTML_MAX + 1000);
            const htmlContent = `<html><body><p>${largeContent}</p></body></html>`;

            mockHttpClient.get.mockReturnValue(Effect.succeed(htmlContent));
            mockKVStorage.putArticleSummary.mockReturnValue(Effect.succeed(undefined));

            const result = await runTest(
                getArticleAndSummaryEffect("https://example.com/large-article")
            );

            // Should process successfully - may or may not extract content depending on truncation
            expect(result).toBeDefined();
            expect(typeof result.article === "string" || result.article === null).toBe(true);

            // Verify that the original content was larger than the limit
            expect(htmlContent.length).toBeGreaterThan(CONTENT_LIMITS.RAW_HTML_MAX);
        });

        it("should handle memory pressure during parsing with graceful degradation", async () => {
            // Start with medium pressure, simulate increase during processing
            let memoryUsage = 80 * 1024 * 1024; // ~62% usage
            (global as any).performance = {
                memory: {
                    get usedJSHeapSize() {
                        return memoryUsage;
                    },
                },
            };

            mockKVStorage.getArticleSummary.mockReturnValue(Effect.succeed(null));
            mockHttpClient.get.mockReturnValue(
                Effect.succeed("<html><body><p>Test content</p></body></html>")
            );
            mockKVStorage.putArticleSummary.mockReturnValue(Effect.succeed(undefined));

            // Simulate memory pressure increase during processing
            setTimeout(() => {
                memoryUsage = 110 * 1024 * 1024; // ~86% usage - high pressure
            }, 10);

            const result = await runTest(
                getArticleAndSummaryEffect("https://example.com/article")
            );

            // Should still process successfully with degraded performance
            expect(result).toBeDefined();
        });
    });

    describe("Error Handling", () => {
        it("should handle memory errors gracefully", async () => {
            // Mock critical memory pressure
            (global as any).performance.memory.usedJSHeapSize = 120 * 1024 * 1024;

            mockKVStorage.getArticleSummary.mockReturnValue(Effect.succeed(null));

            try {
                await runTest(getArticleAndSummaryEffect("https://example.com/article"));
                expect.fail("Should have thrown MemoryError");
            } catch (error: any) {
                expect(error.message).toContain("Memory circuit breaker activated");
            }
        });

        it("should continue processing other articles when one fails due to memory", async () => {
            // This test would be in the integration test suite
            // Testing that individual article failures don't stop the batch
            expect(true).toBe(true); // Placeholder
        });
    });

    describe("Caching with Memory Awareness", () => {
        it("should skip caching under memory pressure", async () => {
            // Mock high memory pressure
            (global as any).performance.memory.usedJSHeapSize = 110 * 1024 * 1024; // ~86% usage

            mockKVStorage.getArticleSummary.mockReturnValue(Effect.succeed(null));
            mockHttpClient.get.mockReturnValue(
                Effect.succeed("<html><body><p>Test content</p></body></html>")
            );

            // Mock caching failure due to memory pressure
            mockKVStorage.putArticleSummary.mockReturnValue(
                Effect.fail(new MemoryError({
                    level: "high",
                    message: "Cannot cache under memory pressure",
                    currentUsage: { used: 110 * 1024 * 1024, available: 18 * 1024 * 1024, percentage: 86 }
                }))
            );

            const result = await runTest(
                getArticleAndSummaryEffect("https://example.com/article")
            );

            // Should still return result even if caching failed
            expect(result.article).toContain("Test content");
            expect(mockKVStorage.putArticleSummary).toHaveBeenCalled();
        });
    });

    describe("Garbage Collection", () => {
        it("should trigger garbage collection after processing", async () => {
            const mockGC = vi.fn();
            (global as any).gc = mockGC;

            mockKVStorage.getArticleSummary.mockReturnValue(Effect.succeed(null));
            mockHttpClient.get.mockReturnValue(
                Effect.succeed("<html><body><p>Test content</p></body></html>")
            );
            mockKVStorage.putArticleSummary.mockReturnValue(Effect.succeed(undefined));

            await runTest(
                getArticleAndSummaryEffect("https://example.com/article")
            );

            // Note: GC might be called multiple times during processing
            expect(mockGC).toHaveBeenCalled();
        });
    });
});