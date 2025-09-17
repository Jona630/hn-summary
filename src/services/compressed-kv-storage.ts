import { Context, Effect, Layer } from "effect";
import type { ArticleSummary } from "../types";
import { Environment } from "./environment";
import { KVError, CompressionError } from "./errors";
import { ContentSizeManager, ContentSizeManagerService, CONTENT_LIMITS } from "./content-size-manager";

// Enhanced KV Storage service interface with compression
export interface CompressedKVStorageService {
    // Basic KV operations (same as original)
    readonly get: <T = string>(
        key: string,
        type?: "text" | "json"
    ) => Effect.Effect<T | null, KVError>;
    readonly put: (
        key: string,
        value: string | object
    ) => Effect.Effect<void, KVError>;
    readonly delete: (key: string) => Effect.Effect<void, KVError>;

    // Enhanced operations with compression
    readonly putCompressed: (
        key: string,
        value: string | object
    ) => Effect.Effect<void, KVError | CompressionError, ContentSizeManagerService>;
    readonly getDecompressed: <T>(
        key: string
    ) => Effect.Effect<T | null, KVError | CompressionError, ContentSizeManagerService>;

    // Domain-specific methods with compression
    readonly getArticleSummary: (
        url: string
    ) => Effect.Effect<ArticleSummary | null, KVError | CompressionError, ContentSizeManagerService>;
    readonly putArticleSummary: (
        url: string,
        summary: ArticleSummary
    ) => Effect.Effect<void, KVError | CompressionError, ContentSizeManagerService>;
}

// Create the service tag
export class CompressedKVStorage extends Context.Tag("CompressedKVStorage")<
    CompressedKVStorage,
    CompressedKVStorageService
>() { }

// Metadata for compressed content
type CompressionMetadata = {
    compressed: boolean;
    originalSize?: number;
    compressedSize?: number;
};

// Wrapper for stored data with compression metadata
type StoredData = {
    data: string;
    metadata: CompressionMetadata;
};

// Helper to determine if content should be compressed
const shouldCompress = (content: string): boolean => {
    return content.length > CONTENT_LIMITS.COMPRESSION_THRESHOLD;
};

// Helper to encode compressed data for KV storage
const encodeCompressedData = (
    compressedData: Uint8Array,
    originalSize: number
): string => {
    // Convert Uint8Array to base64 for storage
    const base64 = btoa(String.fromCharCode(...compressedData));

    const storedData: StoredData = {
        data: base64,
        metadata: {
            compressed: true,
            originalSize,
            compressedSize: compressedData.length,
        },
    };

    return JSON.stringify(storedData);
};

// Helper to decode compressed data from KV storage
const decodeCompressedData = (storedValue: string): {
    data: Uint8Array;
    metadata: CompressionMetadata;
} => {
    const parsed: StoredData = JSON.parse(storedValue);

    // Convert base64 back to Uint8Array
    const binaryString = atob(parsed.data);
    const data = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
        data[i] = binaryString.charCodeAt(i);
    }

    return {
        data,
        metadata: parsed.metadata,
    };
};

// Implementation
const makeCompressedKVStorageService = (kv: KVNamespace): CompressedKVStorageService => ({
    // Basic operations (unchanged from original)
    get: <T = string>(key: string, type: "text" | "json" = "text") =>
        Effect.tryPromise({
            try: () => kv.get(key, type as any) as Promise<T | null>,
            catch: (error) =>
                new KVError({
                    operation: "get",
                    key,
                    message: `Failed to get key '${key}': ${error}`,
                }),
        }),

    put: (key: string, value: string | object) =>
        Effect.tryPromise({
            try: () =>
                kv.put(key, typeof value === "string" ? value : JSON.stringify(value)),
            catch: (error) =>
                new KVError({
                    operation: "put",
                    key,
                    message: `Failed to put key '${key}': ${error}`,
                }),
        }),

    delete: (key: string) =>
        Effect.tryPromise({
            try: () => kv.delete(key),
            catch: (error) =>
                new KVError({
                    operation: "delete",
                    key,
                    message: `Failed to delete key '${key}': ${error}`,
                }),
        }),

    // Enhanced operations with compression
    putCompressed: (key: string, value: string | object) =>
        Effect.gen(function* () {
            const contentSizeManager = yield* ContentSizeManager;

            // Convert value to string for size checking
            const stringValue = typeof value === "string" ? value : JSON.stringify(value);

            if (shouldCompress(stringValue)) {
                // Compress the content
                const compressedData = yield* contentSizeManager.compressContent(stringValue);
                const encodedData = encodeCompressedData(compressedData, stringValue.length);

                // Store compressed data
                yield* Effect.tryPromise({
                    try: () => kv.put(key, encodedData),
                    catch: (error) =>
                        new KVError({
                            operation: "put",
                            key,
                            message: `Failed to put compressed key '${key}': ${error}`,
                        }),
                });
            } else {
                // Store uncompressed with metadata
                const storedData: StoredData = {
                    data: stringValue,
                    metadata: {
                        compressed: false,
                    },
                };

                yield* Effect.tryPromise({
                    try: () => kv.put(key, JSON.stringify(storedData)),
                    catch: (error) =>
                        new KVError({
                            operation: "put",
                            key,
                            message: `Failed to put uncompressed key '${key}': ${error}`,
                        }),
                });
            }
        }),

    getDecompressed: <T>(key: string) =>
        Effect.gen(function* () {
            const contentSizeManager = yield* ContentSizeManager;

            // Get the stored value
            const storedValue = yield* Effect.tryPromise({
                try: () => kv.get(key, "text") as Promise<string | null>,
                catch: (error) =>
                    new KVError({
                        operation: "get",
                        key,
                        message: `Failed to get key '${key}': ${error}`,
                    }),
            });

            if (!storedValue) {
                return null;
            }

            try {
                // Try to parse as StoredData
                const parsed: StoredData = JSON.parse(storedValue);

                // Check if this is our new format with metadata
                if (parsed.metadata !== undefined) {
                    if (parsed.metadata.compressed) {
                        // Decompress the data
                        const { data } = decodeCompressedData(storedValue);
                        const decompressedContent = yield* contentSizeManager.decompressContent(data);

                        // Try to parse as JSON if it looks like JSON
                        try {
                            return JSON.parse(decompressedContent) as T;
                        } catch {
                            return decompressedContent as T;
                        }
                    } else {
                        // Return uncompressed data
                        try {
                            return JSON.parse(parsed.data) as T;
                        } catch {
                            return parsed.data as T;
                        }
                    }
                } else {
                    // This is legacy data - the parsed object is the actual data
                    return parsed as T;
                }
            } catch {
                // Fallback: treat as legacy uncompressed data (not JSON)
                return storedValue as T;
            }
        }),

    // Domain-specific methods with compression
    getArticleSummary: (url: string) =>
        Effect.gen(function* () {
            const result = yield* Effect.tryPromise({
                try: () => kv.get(url, "text") as Promise<string | null>,
                catch: (error) =>
                    new KVError({
                        operation: "get",
                        key: url,
                        message: `Failed to get article summary for '${url}': ${error}`,
                    }),
            });

            if (!result) {
                return null;
            }

            const contentSizeManager = yield* ContentSizeManager;

            try {
                // Try to parse as JSON first
                const parsed = JSON.parse(result);

                // Check if this looks like our new StoredData format
                if (parsed.metadata !== undefined && parsed.data !== undefined) {
                    const storedData = parsed as StoredData;

                    if (storedData.metadata.compressed) {
                        // Decompress and parse
                        const { data } = decodeCompressedData(result);
                        const decompressedContent = yield* contentSizeManager.decompressContent(data);
                        return JSON.parse(decompressedContent) as ArticleSummary;
                    } else {
                        // Parse uncompressed data with metadata
                        return JSON.parse(storedData.data) as ArticleSummary;
                    }
                } else {
                    // This is legacy data - the parsed object is the actual ArticleSummary
                    return parsed as ArticleSummary;
                }
            } catch (parseError) {
                return yield* Effect.fail(
                    new KVError({
                        operation: "get",
                        key: url,
                        message: `Failed to parse article summary for '${url}': ${parseError}`,
                    })
                );
            }
        }),

    putArticleSummary: (url: string, summary: ArticleSummary) =>
        Effect.gen(function* () {
            const contentSizeManager = yield* ContentSizeManager;
            const stringValue = JSON.stringify(summary);

            if (shouldCompress(stringValue)) {
                // Compress the article summary
                const compressedData = yield* contentSizeManager.compressContent(stringValue);
                const encodedData = encodeCompressedData(compressedData, stringValue.length);

                yield* Effect.tryPromise({
                    try: () => kv.put(url, encodedData),
                    catch: (error) =>
                        new KVError({
                            operation: "put",
                            key: url,
                            message: `Failed to put compressed article summary for '${url}': ${error}`,
                        }),
                });
            } else {
                // Store uncompressed with metadata
                const storedData: StoredData = {
                    data: stringValue,
                    metadata: {
                        compressed: false,
                    },
                };

                yield* Effect.tryPromise({
                    try: () => kv.put(url, JSON.stringify(storedData)),
                    catch: (error) =>
                        new KVError({
                            operation: "put",
                            key: url,
                            message: `Failed to put uncompressed article summary for '${url}': ${error}`,
                        }),
                });
            }
        }),
});

// Layer for providing the compressed KV storage service
export const CompressedKVStorageServiceLive = Layer.effect(
    CompressedKVStorage,
    Effect.gen(function* () {
        const env = yield* Environment;
        const kv = yield* env.getKV("summary_rss_articles");
        return makeCompressedKVStorageService(kv);
    })
);