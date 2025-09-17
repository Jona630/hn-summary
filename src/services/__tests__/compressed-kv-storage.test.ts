import { describe, it, expect, beforeEach, vi } from "vitest";
import { Effect, Layer, Context } from "effect";
import { CompressedKVStorage, CompressedKVStorageService, CompressedKVStorageServiceLive } from "../compressed-kv-storage";
import { ContentSizeManager, ContentSizeManagerService, ContentSizeManagerLive, CONTENT_LIMITS } from "../content-size-manager";
import { Environment } from "../environment";
import { KVError, CompressionError } from "../errors";
import type { ArticleSummary } from "../../types";

// Mock KV namespace with test inspection capability
type MockKVNamespace = KVNamespace & { _storage: Map<string, string> };

const createMockKV = (): MockKVNamespace => {
    const storage = new Map<string, string>();

    return {
        get: vi.fn((key: string, type?: string) => {
            const value = storage.get(key);
            if (!value) return Promise.resolve(null);

            if (type === "json") {
                try {
                    return Promise.resolve(JSON.parse(value));
                } catch {
                    return Promise.resolve(value);
                }
            }
            return Promise.resolve(value);
        }),
        put: vi.fn((key: string, value: string) => {
            storage.set(key, value);
            return Promise.resolve();
        }),
        delete: vi.fn((key: string) => {
            storage.delete(key);
            return Promise.resolve();
        }),
        list: vi.fn(() => Promise.resolve({ keys: [], list_complete: true, cursor: undefined })),
        getWithMetadata: vi.fn((key: string) => {
            const value = storage.get(key);
            return Promise.resolve({
                value: value || null,
                metadata: null
            });
        }),
        _storage: storage, // For test inspection
    } as unknown as MockKVNamespace;
};

// Mock environment service
const createMockEnvironment = (mockKV: ReturnType<typeof createMockKV>) => ({
    getKV: vi.fn(() => Effect.succeed(mockKV)),
    getAI: vi.fn(() => Effect.succeed({} as Ai)),
});

// Test layer setup
const createTestLayer = (mockKV: ReturnType<typeof createMockKV>) => {
    const mockEnv = createMockEnvironment(mockKV);

    const MockEnvironmentLive = Layer.succeed(Environment, mockEnv);

    return Layer.provide(
        Layer.merge(CompressedKVStorageServiceLive, ContentSizeManagerLive),
        MockEnvironmentLive
    );
};

describe("CompressedKVStorageService", () => {
    let mockKV: ReturnType<typeof createMockKV>;
    let testLayer: ReturnType<typeof createTestLayer>;

    beforeEach(() => {
        mockKV = createMockKV();
        testLayer = createTestLayer(mockKV);
    });

    describe("Basic KV Operations", () => {
        it("should get a value that exists", async () => {
            mockKV._storage.set("test-key", "test-value");

            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                return yield* kvStorage.get("test-key");
            });

            const result = await Effect.runPromise(Effect.provide(program, testLayer));
            expect(result).toBe("test-value");
        });

        it("should return null for non-existent key", async () => {
            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                return yield* kvStorage.get("non-existent");
            });

            const result = await Effect.runPromise(Effect.provide(program, testLayer));
            expect(result).toBeNull();
        });

        it("should put a value", async () => {
            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                yield* kvStorage.put("test-key", "test-value");
            });

            await Effect.runPromise(Effect.provide(program, testLayer));
            expect(mockKV.put as any).toHaveBeenCalledWith("test-key", "test-value");
        });

        it("should delete a value", async () => {
            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                yield* kvStorage.delete("test-key");
            });

            await Effect.runPromise(Effect.provide(program, testLayer));
            expect(mockKV.delete as any).toHaveBeenCalledWith("test-key");
        });
    });

    describe("Compression Operations", () => {
        it("should store small content without compression", async () => {
            const smallContent = "small content";

            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                yield* kvStorage.putCompressed("test-key", smallContent);
            });

            await Effect.runPromise(Effect.provide(program, testLayer));

            // Verify it was stored with metadata indicating no compression
            const storedValue = mockKV._storage.get("test-key");
            expect(storedValue).toBeDefined();

            const parsed = JSON.parse(storedValue!);
            expect(parsed.metadata.compressed).toBe(false);
            expect(parsed.data).toBe(smallContent);
        });

        it("should compress large content automatically", async () => {
            // Create content larger than compression threshold
            const largeContent = "x".repeat(CONTENT_LIMITS.COMPRESSION_THRESHOLD + 1000);

            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                yield* kvStorage.putCompressed("test-key", largeContent);
            });

            await Effect.runPromise(Effect.provide(program, testLayer));

            // Verify it was stored with compression metadata
            const storedValue = mockKV._storage.get("test-key");
            expect(storedValue).toBeDefined();

            const parsed = JSON.parse(storedValue!);
            expect(parsed.metadata.compressed).toBe(true);
            expect(parsed.metadata.originalSize).toBe(largeContent.length);
            expect(parsed.metadata.compressedSize).toBeDefined();
        });

        it("should decompress content transparently", async () => {
            const originalContent = "x".repeat(CONTENT_LIMITS.COMPRESSION_THRESHOLD + 1000);

            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;

                // Store compressed content
                yield* kvStorage.putCompressed("test-key", originalContent);

                // Retrieve and decompress
                return yield* kvStorage.getDecompressed<string>("test-key");
            });

            const result = await Effect.runPromise(Effect.provide(program, testLayer));
            expect(result).toBe(originalContent);
        });

        it("should handle JSON objects with compression", async () => {
            const largeObject = {
                title: "x".repeat(CONTENT_LIMITS.COMPRESSION_THRESHOLD + 500),
                content: "y".repeat(1000),
                metadata: { tags: ["tag1", "tag2"], date: "2024-01-01" }
            };

            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;

                // Store compressed object
                yield* kvStorage.putCompressed("test-key", largeObject);

                // Retrieve and decompress
                return yield* kvStorage.getDecompressed<typeof largeObject>("test-key");
            });

            const result = await Effect.runPromise(Effect.provide(program, testLayer));
            expect(result).toEqual(largeObject);
        });

        it("should handle legacy uncompressed data", async () => {
            // Simulate legacy data stored without compression metadata
            const legacyData = { title: "Legacy Article", content: "Legacy content" };
            mockKV._storage.set("legacy-key", JSON.stringify(legacyData));

            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                return yield* kvStorage.getDecompressed<typeof legacyData>("legacy-key");
            });

            const result = await Effect.runPromise(Effect.provide(program, testLayer));
            expect(result).toEqual(legacyData);
        });
    });

    describe("Article Summary Operations", () => {
        const sampleArticle: ArticleSummary = {
            article: "Test Article Content",
            summary: "This is a test summary",
        };

        it("should store and retrieve small article summaries without compression", async () => {
            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;

                // Store article
                yield* kvStorage.putArticleSummary("https://example.com/article", sampleArticle);

                // Retrieve article
                return yield* kvStorage.getArticleSummary("https://example.com/article");
            });

            const result = await Effect.runPromise(Effect.provide(program, testLayer));
            expect(result).toEqual(sampleArticle);
        });

        it("should compress large article summaries", async () => {
            const largeArticle: ArticleSummary = {
                ...sampleArticle,
                summary: "x".repeat(CONTENT_LIMITS.COMPRESSION_THRESHOLD + 1000),
            };

            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;

                // Store large article
                yield* kvStorage.putArticleSummary("https://example.com/large-article", largeArticle);

                // Retrieve article
                return yield* kvStorage.getArticleSummary("https://example.com/large-article");
            });

            const result = await Effect.runPromise(Effect.provide(program, testLayer));
            expect(result).toEqual(largeArticle);

            // Verify compression was used
            const storedValue = mockKV._storage.get("https://example.com/large-article");
            const parsed = JSON.parse(storedValue!);
            expect(parsed.metadata.compressed).toBe(true);
        });

        it("should return null for non-existent article", async () => {
            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                return yield* kvStorage.getArticleSummary("https://example.com/non-existent");
            });

            const result = await Effect.runPromise(Effect.provide(program, testLayer));
            expect(result).toBeNull();
        });

        it("should handle legacy article format", async () => {
            // Store article in legacy format (direct JSON without metadata)
            mockKV._storage.set("legacy-article", JSON.stringify(sampleArticle));

            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                return yield* kvStorage.getArticleSummary("legacy-article");
            });

            const result = await Effect.runPromise(Effect.provide(program, testLayer));
            expect(result).toEqual(sampleArticle);
        });
    });

    describe("Error Handling", () => {
        it("should handle KV get errors", async () => {
            (mockKV.get as any).mockRejectedValueOnce(new Error("KV get failed"));

            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                return yield* kvStorage.get("test-key");
            });

            await expect(Effect.runPromise(Effect.provide(program, testLayer)))
                .rejects.toThrow("Failed to get key 'test-key'");
        });

        it("should handle KV put errors", async () => {
            (mockKV.put as any).mockRejectedValueOnce(new Error("KV put failed"));

            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                return yield* kvStorage.put("test-key", "test-value");
            });

            await expect(Effect.runPromise(Effect.provide(program, testLayer)))
                .rejects.toThrow("Failed to put key 'test-key'");
        });

        it("should handle compression errors", async () => {
            // Mock ContentSizeManager to fail compression
            const failingContentManager = {
                validateContentSize: () => Effect.succeed(true),
                truncateContent: (content: string, maxSize: number) => Effect.succeed(content),
                compressContent: () => Effect.fail(new CompressionError({
                    operation: "compress",
                    message: "Compression failed"
                })),
                decompressContent: () => Effect.fail(new CompressionError({
                    operation: "decompress",
                    message: "Decompression failed"
                })),
            };

            const MockEnvironmentLive = Layer.succeed(Environment, createMockEnvironment(mockKV));

            const failingLayer = Layer.provide(
                Layer.merge(
                    CompressedKVStorageServiceLive,
                    Layer.succeed(ContentSizeManager, failingContentManager)
                ),
                MockEnvironmentLive
            );

            const largeContent = "x".repeat(CONTENT_LIMITS.COMPRESSION_THRESHOLD + 1000);

            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                return yield* kvStorage.putCompressed("test-key", largeContent);
            });

            await expect(Effect.runPromise(Effect.provide(program, failingLayer)))
                .rejects.toThrow("Compression failed");
        });

        it("should handle malformed stored data gracefully", async () => {
            // Store malformed JSON
            mockKV._storage.set("malformed-key", "invalid json {");

            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                return yield* kvStorage.getDecompressed<string>("malformed-key");
            });

            const result = await Effect.runPromise(Effect.provide(program, testLayer));
            expect(result).toBe("invalid json {");
        });
    });

    describe("Compression Threshold Logic", () => {
        it("should not compress content below threshold", async () => {
            const smallContent = "x".repeat(CONTENT_LIMITS.COMPRESSION_THRESHOLD - 100);

            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                yield* kvStorage.putCompressed("test-key", smallContent);
            });

            await Effect.runPromise(Effect.provide(program, testLayer));

            const storedValue = mockKV._storage.get("test-key");
            const parsed = JSON.parse(storedValue!);
            expect(parsed.metadata.compressed).toBe(false);
        });

        it("should compress content at threshold boundary", async () => {
            const thresholdContent = "x".repeat(CONTENT_LIMITS.COMPRESSION_THRESHOLD + 1);

            const program = Effect.gen(function* () {
                const kvStorage = yield* CompressedKVStorage;
                yield* kvStorage.putCompressed("test-key", thresholdContent);
            });

            await Effect.runPromise(Effect.provide(program, testLayer));

            const storedValue = mockKV._storage.get("test-key");
            const parsed = JSON.parse(storedValue!);
            expect(parsed.metadata.compressed).toBe(true);
        });
    });
});