import { describe, it, expect } from "vitest";
import { Effect } from "effect";
import { ContentSizeManager, ContentSizeManagerLive, ContentSizeManagerService, CONTENT_LIMITS } from "../content-size-manager.js";
import { CompressionError } from "../errors.js";

describe("ContentSizeManager", () => {
    const runTest = <A, E>(effect: Effect.Effect<A, E, ContentSizeManagerService>) =>
        Effect.runSync(Effect.provide(effect, ContentSizeManagerLive));

    describe("validateContentSize", () => {
        it("should return true for content within size limit", () => {
            const smallContent = "a".repeat(1000); // 1KB
            const result = runTest(
                Effect.gen(function* () {
                    const manager = yield* ContentSizeManager;
                    return yield* manager.validateContentSize(smallContent);
                })
            );
            expect(result).toBe(true);
        });

        it("should return false for content exceeding size limit", () => {
            const largeContent = "a".repeat(CONTENT_LIMITS.RAW_HTML_MAX + 1000); // Over 500KB
            const result = runTest(
                Effect.gen(function* () {
                    const manager = yield* ContentSizeManager;
                    return yield* manager.validateContentSize(largeContent);
                })
            );
            expect(result).toBe(false);
        });

        it("should return true for content exactly at size limit", () => {
            const exactContent = "a".repeat(CONTENT_LIMITS.RAW_HTML_MAX); // Exactly 500KB
            const result = runTest(
                Effect.gen(function* () {
                    const manager = yield* ContentSizeManager;
                    return yield* manager.validateContentSize(exactContent);
                })
            );
            expect(result).toBe(true);
        });
    });

    describe("truncateContent", () => {
        it("should return content unchanged if within size limit", () => {
            const content = "<p>Hello world</p>";
            const maxSize = 1000;
            const result = runTest(
                Effect.gen(function* () {
                    const manager = yield* ContentSizeManager;
                    return yield* manager.truncateContent(content, maxSize);
                })
            );
            expect(result).toBe(content);
        });

        it("should truncate content that exceeds size limit", () => {
            const content = "a".repeat(1000);
            const maxSize = 500;
            const result = runTest(
                Effect.gen(function* () {
                    const manager = yield* ContentSizeManager;
                    return yield* manager.truncateContent(content, maxSize);
                })
            );
            expect(result.length).toBeLessThanOrEqual(maxSize + 50); // Allow for truncation comment
            expect(result).toContain("<!-- Content truncated for memory optimization -->");
        });

        it("should safely truncate HTML without breaking tags", () => {
            const content = "<div><p>This is a long paragraph that should be truncated safely</p><span>More content</span></div>";
            const maxSize = 50;
            const result = runTest(
                Effect.gen(function* () {
                    const manager = yield* ContentSizeManager;
                    return yield* manager.truncateContent(content, maxSize);
                })
            );

            // Should not end in the middle of a tag
            expect(result).not.toMatch(/<[^>]*$/);
            expect(result).toContain("<!-- Content truncated for memory optimization -->");
        });

        it("should find safe truncation points at tag boundaries", () => {
            const content = "<p>Short</p><div>This is longer content that will be truncated</div>";
            const maxSize = 20; // Should truncate after the first tag
            const result = runTest(
                Effect.gen(function* () {
                    const manager = yield* ContentSizeManager;
                    return yield* manager.truncateContent(content, maxSize);
                })
            );

            expect(result).toContain("<p>Short</p>");
            expect(result).toContain("<!-- Content truncated for memory optimization -->");
        });
    });

    describe("compressContent", () => {
        it("should compress and decompress content correctly", async () => {
            const originalContent = "This is a test content that should be compressed and then decompressed back to the original.".repeat(100);

            const result = await Effect.runPromise(
                Effect.provide(
                    Effect.gen(function* () {
                        const manager = yield* ContentSizeManager;
                        const compressed = yield* manager.compressContent(originalContent);
                        const decompressed = yield* manager.decompressContent(compressed);
                        return { compressed, decompressed };
                    }),
                    ContentSizeManagerLive
                )
            );

            expect(result.decompressed).toBe(originalContent);
            expect(result.compressed.length).toBeLessThan(originalContent.length);
        });

        it("should handle empty content", async () => {
            const emptyContent = "";

            const result = await Effect.runPromise(
                Effect.provide(
                    Effect.gen(function* () {
                        const manager = yield* ContentSizeManager;
                        const compressed = yield* manager.compressContent(emptyContent);
                        const decompressed = yield* manager.decompressContent(compressed);
                        return decompressed;
                    }),
                    ContentSizeManagerLive
                )
            );

            expect(result).toBe(emptyContent);
        });

        it("should handle large content efficiently", async () => {
            const largeContent = "Large content block. ".repeat(1000); // ~20KB

            const result = await Effect.runPromise(
                Effect.provide(
                    Effect.gen(function* () {
                        const manager = yield* ContentSizeManager;
                        const compressed = yield* manager.compressContent(largeContent);
                        const decompressed = yield* manager.decompressContent(compressed);
                        return {
                            originalSize: largeContent.length,
                            compressedSize: compressed.length,
                            decompressed: decompressed === largeContent
                        };
                    }),
                    ContentSizeManagerLive
                )
            );

            expect(result.decompressed).toBe(true);
            expect(result.compressedSize).toBeLessThan(result.originalSize);
            // Compression should be significant for repetitive content
            expect(result.compressedSize).toBeLessThan(result.originalSize * 0.5);
        });
    });

    describe("decompressContent", () => {
        it("should handle invalid compressed data gracefully", async () => {
            const invalidData = new Uint8Array([1, 2, 3, 4, 5]); // Not valid gzip data

            const result = await Effect.runPromise(
                Effect.provide(
                    Effect.gen(function* () {
                        const manager = yield* ContentSizeManager;
                        return yield* manager.decompressContent(invalidData);
                    }),
                    ContentSizeManagerLive
                ).pipe(Effect.flip) // Flip to get the error
            );

            expect(result).toBeInstanceOf(CompressionError);
            expect(result.operation).toBe("decompress");
        });
    });

    describe("CONTENT_LIMITS", () => {
        it("should have correct size limits", () => {
            expect(CONTENT_LIMITS.RAW_HTML_MAX).toBe(500 * 1024);
            expect(CONTENT_LIMITS.PROCESSED_MAX).toBe(1024 * 1024);
            expect(CONTENT_LIMITS.COMPRESSION_THRESHOLD).toBe(50 * 1024);
            expect(CONTENT_LIMITS.CHUNK_SIZE).toBe(100 * 1024);
        });
    });
});