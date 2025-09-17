import { Context, Effect, Layer } from "effect";
import { MemoryMonitor, MemoryPressureLevel } from "./memory-monitor";
import { PerformanceMetrics, PerformanceEvent } from "./performance-metrics";
import { SessionCacheEntry, CacheError, CacheStatistics } from "./session-cache";

/**
 * Enhanced cache service that integrates with memory monitoring
 * and automatically evicts entries based on memory pressure
 */
export interface MemoryAwareCacheService {
    /** Get an entry from cache with memory pressure awareness */
    readonly get: (articleId: string) => Effect.Effect<SessionCacheEntry | null, never, MemoryMonitor | PerformanceMetrics>;

    /** Set an entry in cache with memory validation */
    readonly set: (articleId: string, content: string, summary?: string) => Effect.Effect<void, CacheError, MemoryMonitor | PerformanceMetrics>;

    /** Evict entries based on memory pressure */
    readonly evictByMemoryPressure: () => Effect.Effect<number, never, MemoryMonitor | PerformanceMetrics>;

    /** Get cache statistics with memory usage */
    readonly getStatistics: () => Effect.Effect<CacheStatistics & { memoryPressureEvictions: number }, never>;

    /** Clear all cache entries */
    readonly clear: () => Effect.Effect<void, never, PerformanceMetrics>;

    /** Cleanup expired entries */
    readonly cleanup: () => Effect.Effect<number, never, PerformanceMetrics>;

    /** Check if cache can accept new entries based on memory pressure */
    readonly canAcceptNewEntry: (contentSize: number) => Effect.Effect<boolean, never, MemoryMonitor>;
}

/**
 * Create the service tag
 */
export class MemoryAwareCache extends Context.Tag("MemoryAwareCache")<
    MemoryAwareCache,
    MemoryAwareCacheService
>() { }

/**
 * Memory pressure thresholds for cache eviction
 */
const MEMORY_EVICTION_THRESHOLDS = {
    /** Start evicting oldest entries when memory pressure is medium */
    MEDIUM_PRESSURE_EVICT_PERCENT: 25, // Evict 25% of entries
    /** Aggressively evict when memory pressure is high */
    HIGH_PRESSURE_EVICT_PERCENT: 50, // Evict 50% of entries
    /** Emergency eviction when memory pressure is critical */
    CRITICAL_PRESSURE_EVICT_PERCENT: 75, // Evict 75% of entries
} as const;

/**
 * Implementation of MemoryAwareCacheService
 */
const makeMemoryAwareCacheService = (): MemoryAwareCacheService => {
    // Internal cache storage
    const cache = new Map<string, SessionCacheEntry>();
    const accessOrder: string[] = []; // For LRU tracking

    // Statistics tracking
    let stats = {
        hits: 0,
        misses: 0,
        evictions: 0,
        memoryPressureEvictions: 0,
    };

    // Configuration
    const MAX_SIZE_BYTES = 10 * 1024 * 1024; // 10MB
    const TTL_MS = 60 * 60 * 1000; // 1 hour

    // Helper functions
    const calculateSize = (content: string, summary?: string): number => {
        const contentSize = new TextEncoder().encode(content).length;
        const summarySize = summary ? new TextEncoder().encode(summary).length : 0;
        return contentSize + summarySize + 100; // Add overhead for metadata
    };

    const updateAccessOrder = (articleId: string): void => {
        const index = accessOrder.indexOf(articleId);
        if (index > -1) {
            accessOrder.splice(index, 1);
        }
        accessOrder.push(articleId);
    };

    const isExpired = (entry: SessionCacheEntry): boolean => {
        return Date.now() - entry.timestamp > TTL_MS;
    };

    const getCurrentSize = (): number => {
        return Array.from(cache.values()).reduce((total, entry) => total + entry.size, 0);
    };

    const evictEntries = (count: number, reason: "size" | "ttl" | "memory_pressure"): Effect.Effect<number, never, PerformanceMetrics> =>
        Effect.gen(function* () {
            const performanceMetrics = yield* PerformanceMetrics;
            let evicted = 0;

            while (evicted < count && accessOrder.length > 0) {
                const oldestId = accessOrder[0];
                if (oldestId && cache.has(oldestId)) {
                    cache.delete(oldestId);
                    accessOrder.shift();
                    evicted++;
                    stats.evictions++;

                    if (reason === "memory_pressure") {
                        stats.memoryPressureEvictions++;
                    }

                    // Record eviction event
                    yield* performanceMetrics.recordEvent({
                        type: "cache_eviction",
                        articleId: oldestId,
                        reason,
                        timestamp: Date.now(),
                    });
                } else {
                    // Remove invalid entry from access order
                    accessOrder.shift();
                }
            }

            return evicted;
        });

    const evictUntilUnderLimit = (): Effect.Effect<void, never, PerformanceMetrics> =>
        Effect.gen(function* () {
            while (getCurrentSize() > MAX_SIZE_BYTES && cache.size > 0) {
                yield* evictEntries(1, "size");
            }
        });

    return {
        get: (articleId: string) =>
            Effect.gen(function* () {
                const memoryMonitor = yield* MemoryMonitor;
                const performanceMetrics = yield* PerformanceMetrics;

                const entry = cache.get(articleId);

                if (!entry) {
                    stats.misses++;
                    yield* performanceMetrics.recordEvent({
                        type: "cache_miss",
                        articleId,
                        timestamp: Date.now(),
                    });
                    return null;
                }

                if (isExpired(entry)) {
                    cache.delete(articleId);
                    const index = accessOrder.indexOf(articleId);
                    if (index > -1) {
                        accessOrder.splice(index, 1);
                    }
                    stats.misses++;
                    yield* performanceMetrics.recordEvent({
                        type: "cache_miss",
                        articleId,
                        timestamp: Date.now(),
                    });
                    return null;
                }

                // Update access tracking
                entry.accessCount++;
                entry.lastAccessed = Date.now();
                updateAccessOrder(articleId);
                stats.hits++;

                // Record cache hit
                yield* performanceMetrics.recordEvent({
                    type: "cache_hit",
                    articleId,
                    timestamp: Date.now(),
                });

                // Check memory pressure and potentially evict other entries
                const pressure = yield* memoryMonitor.checkMemoryPressure();
                if (pressure === "high" || pressure === "critical") {
                    // Proactively evict some entries to reduce memory pressure
                    const evictCount = Math.max(1, Math.floor(cache.size * 0.1)); // Evict 10%
                    yield* evictEntries(evictCount, "memory_pressure");
                }

                return entry;
            }),

        set: (articleId: string, content: string, summary?: string) =>
            Effect.gen(function* () {
                const memoryMonitor = yield* MemoryMonitor;
                const performanceMetrics = yield* PerformanceMetrics;

                const size = calculateSize(content, summary);

                // Check if we can accept this entry based on memory pressure
                const canAccept = yield* Effect.gen(function* () {
                    const pressure = yield* memoryMonitor.checkMemoryPressure();

                    // Don't accept new entries under critical memory pressure
                    if (pressure === "critical") {
                        return false;
                    }

                    // Under high pressure, only accept small entries
                    if (pressure === "high" && size > 100 * 1024) { // 100KB limit under high pressure
                        return false;
                    }

                    return true;
                });

                if (!canAccept) {
                    const pressure = yield* memoryMonitor.checkMemoryPressure();
                    return yield* Effect.fail(
                        new CacheError('set', articleId, new Error(`Cannot cache entry due to ${pressure} memory pressure`))
                    );
                }

                const now = Date.now();
                const entry: SessionCacheEntry = {
                    content,
                    summary,
                    timestamp: now,
                    accessCount: 0,
                    lastAccessed: now,
                    size,
                };

                // Remove existing entry if present
                if (cache.has(articleId)) {
                    const index = accessOrder.indexOf(articleId);
                    if (index > -1) {
                        accessOrder.splice(index, 1);
                    }
                }

                cache.set(articleId, entry);
                updateAccessOrder(articleId);

                // Evict if necessary to stay under size limit
                yield* evictUntilUnderLimit();

                // Check memory pressure after adding entry
                const pressure = yield* memoryMonitor.checkMemoryPressure();
                if (pressure === "high" || pressure === "critical") {
                    // Record memory pressure event
                    const usage = yield* memoryMonitor.getCurrentUsage();
                    yield* performanceMetrics.recordEvent({
                        type: "memory_pressure",
                        level: pressure,
                        usage: usage.percentage,
                        timestamp: Date.now(),
                    });
                }
            }),

        evictByMemoryPressure: () =>
            Effect.gen(function* () {
                const memoryMonitor = yield* MemoryMonitor;
                const performanceMetrics = yield* PerformanceMetrics;

                const pressure = yield* memoryMonitor.checkMemoryPressure();
                let evictCount = 0;

                switch (pressure) {
                    case "medium":
                        evictCount = Math.floor(cache.size * MEMORY_EVICTION_THRESHOLDS.MEDIUM_PRESSURE_EVICT_PERCENT / 100);
                        break;
                    case "high":
                        evictCount = Math.floor(cache.size * MEMORY_EVICTION_THRESHOLDS.HIGH_PRESSURE_EVICT_PERCENT / 100);
                        break;
                    case "critical":
                        evictCount = Math.floor(cache.size * MEMORY_EVICTION_THRESHOLDS.CRITICAL_PRESSURE_EVICT_PERCENT / 100);
                        break;
                    default:
                        return 0; // No eviction needed under low pressure
                }

                if (evictCount > 0) {
                    const evicted = yield* evictEntries(evictCount, "memory_pressure");

                    // Record memory pressure event
                    const usage = yield* memoryMonitor.getCurrentUsage();
                    yield* performanceMetrics.recordEvent({
                        type: "memory_pressure",
                        level: pressure,
                        usage: usage.percentage,
                        timestamp: Date.now(),
                    });

                    return evicted;
                }

                return 0;
            }),

        getStatistics: () =>
            Effect.sync(() => {
                const totalRequests = stats.hits + stats.misses;
                const hitRate = totalRequests > 0 ? stats.hits / totalRequests : 0;
                const totalSize = getCurrentSize();
                const averageEntrySize = cache.size > 0 ? totalSize / cache.size : 0;

                return {
                    hits: stats.hits,
                    misses: stats.misses,
                    evictions: stats.evictions,
                    totalSize,
                    entryCount: cache.size,
                    hitRate,
                    averageEntrySize,
                    memoryPressureEvictions: stats.memoryPressureEvictions,
                };
            }),

        clear: () =>
            Effect.gen(function* () {
                const performanceMetrics = yield* PerformanceMetrics;

                // Record eviction events for all entries
                for (const articleId of cache.keys()) {
                    yield* performanceMetrics.recordEvent({
                        type: "cache_eviction",
                        articleId,
                        reason: "size", // Clear is considered a size-based eviction
                        timestamp: Date.now(),
                    });
                }

                cache.clear();
                accessOrder.length = 0;
                stats = { hits: 0, misses: 0, evictions: 0, memoryPressureEvictions: 0 };
            }),

        cleanup: () =>
            Effect.gen(function* () {
                const performanceMetrics = yield* PerformanceMetrics;
                let removedCount = 0;
                const now = Date.now();

                for (const [articleId, entry] of cache.entries()) {
                    if (now - entry.timestamp > TTL_MS) {
                        cache.delete(articleId);
                        const index = accessOrder.indexOf(articleId);
                        if (index > -1) {
                            accessOrder.splice(index, 1);
                        }
                        removedCount++;

                        // Record TTL eviction event
                        yield* performanceMetrics.recordEvent({
                            type: "cache_eviction",
                            articleId,
                            reason: "ttl",
                            timestamp: Date.now(),
                        });
                    }
                }

                return removedCount;
            }),

        canAcceptNewEntry: (contentSize: number) =>
            Effect.gen(function* () {
                const memoryMonitor = yield* MemoryMonitor;
                const pressure = yield* memoryMonitor.checkMemoryPressure();

                // Don't accept new entries under critical memory pressure
                if (pressure === "critical") {
                    return false;
                }

                // Under high pressure, only accept small entries
                if (pressure === "high" && contentSize > 100 * 1024) { // 100KB limit
                    return false;
                }

                // Check if adding this entry would exceed cache size limit
                const currentSize = getCurrentSize();
                if (currentSize + contentSize > MAX_SIZE_BYTES) {
                    // Check if we can make room by evicting entries
                    const availableForEviction = cache.size > 0;
                    return availableForEviction;
                }

                return true;
            }),
    };
};

/**
 * Layer for providing the MemoryAwareCache service
 */
export const MemoryAwareCacheServiceLive = Layer.effect(
    MemoryAwareCache,
    Effect.sync(() => makeMemoryAwareCacheService())
);