import { Effect } from "effect";
import { MemoryMonitor } from "./memory-monitor";
import { PerformanceMetrics } from "./performance-metrics";

export interface SessionCacheEntry {
    content: string;
    summary?: string;
    timestamp: number;
    accessCount: number;
    lastAccessed: number;
    size: number; // Size in bytes for memory tracking
}

export interface CacheStatistics {
    hits: number;
    misses: number;
    evictions: number;
    totalSize: number;
    entryCount: number;
    hitRate: number;
}

export class CacheError extends Error {
    constructor(
        public operation: 'get' | 'set' | 'evict' | 'clear',
        public articleId: string,
        public cause?: Error
    ) {
        super(`Cache ${operation} failed for ${articleId}: ${cause?.message}`);
        this.name = 'CacheError';
    }
}

export interface SessionCacheService {
    get(articleId: string): Effect.Effect<SessionCacheEntry | null, never, MemoryMonitor | PerformanceMetrics>;
    set(articleId: string, content: string, summary?: string): Effect.Effect<void, CacheError, MemoryMonitor | PerformanceMetrics>;
    evictOldest(): Effect.Effect<void, never, PerformanceMetrics>;
    clear(): Effect.Effect<void, never, PerformanceMetrics>;
    getStatistics(): Effect.Effect<CacheStatistics, never>;
    cleanup(): Effect.Effect<number, never, PerformanceMetrics>; // Returns number of expired entries removed
    evictByMemoryPressure(): Effect.Effect<number, never, MemoryMonitor | PerformanceMetrics>; // New method for memory-based eviction
}

class SessionCacheServiceImpl implements SessionCacheService {
    private cache = new Map<string, SessionCacheEntry>();
    private accessOrder: string[] = []; // For LRU tracking
    private stats = {
        hits: 0,
        misses: 0,
        evictions: 0
    };

    private readonly MAX_SIZE_BYTES = 10 * 1024 * 1024; // 10MB
    private readonly TTL_MS = 60 * 60 * 1000; // 1 hour

    private calculateSize(content: string, summary?: string): number {
        // Calculate approximate size in bytes (UTF-8 encoding)
        const contentSize = new TextEncoder().encode(content).length;
        const summarySize = summary ? new TextEncoder().encode(summary).length : 0;
        return contentSize + summarySize + 100; // Add overhead for metadata
    }

    private updateAccessOrder(articleId: string): void {
        // Remove from current position
        const index = this.accessOrder.indexOf(articleId);
        if (index > -1) {
            this.accessOrder.splice(index, 1);
        }
        // Add to end (most recently used)
        this.accessOrder.push(articleId);
    }

    private isExpired(entry: SessionCacheEntry): boolean {
        return Date.now() - entry.timestamp > this.TTL_MS;
    }

    private getCurrentSize(): number {
        return Array.from(this.cache.values()).reduce((total, entry) => total + entry.size, 0);
    }

    private evictUntilUnderLimit(): void {
        while (this.getCurrentSize() > this.MAX_SIZE_BYTES && this.cache.size > 0) {
            const oldestId = this.accessOrder[0];
            if (oldestId) {
                this.cache.delete(oldestId);
                this.accessOrder.shift();
                this.stats.evictions++;
            }
        }
    }

    private evictUntilUnderLimitWithMetrics(performanceMetrics: any): Effect.Effect<void, never> {
        return Effect.gen(function* () {
            while (this.getCurrentSize() > this.MAX_SIZE_BYTES && this.cache.size > 0) {
                const oldestId = this.accessOrder[0];
                if (oldestId) {
                    this.cache.delete(oldestId);
                    this.accessOrder.shift();
                    this.stats.evictions++;

                    // Record eviction event
                    yield* performanceMetrics.recordEvent({
                        type: "cache_eviction",
                        articleId: oldestId,
                        reason: "size",
                        timestamp: Date.now(),
                    });
                }
            }
        }.bind(this));
    }

    get(articleId: string): Effect.Effect<SessionCacheEntry | null, never, MemoryMonitor | PerformanceMetrics> {
        return Effect.gen(function* () {
            const memoryMonitor = yield* MemoryMonitor;
            const performanceMetrics = yield* PerformanceMetrics;

            const entry = this.cache.get(articleId);

            if (!entry) {
                this.stats.misses++;
                yield* performanceMetrics.recordEvent({
                    type: "cache_miss",
                    articleId,
                    timestamp: Date.now(),
                });
                return null;
            }

            if (this.isExpired(entry)) {
                this.cache.delete(articleId);
                const index = this.accessOrder.indexOf(articleId);
                if (index > -1) {
                    this.accessOrder.splice(index, 1);
                }
                this.stats.misses++;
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
            this.updateAccessOrder(articleId);
            this.stats.hits++;

            // Record cache hit
            yield* performanceMetrics.recordEvent({
                type: "cache_hit",
                articleId,
                timestamp: Date.now(),
            });

            // Check memory pressure and potentially evict other entries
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

            return entry;
        }.bind(this));
    }

    set(articleId: string, content: string, summary?: string): Effect.Effect<void, CacheError, MemoryMonitor | PerformanceMetrics> {
        return Effect.gen(function* () {
            const memoryMonitor = yield* MemoryMonitor;
            const performanceMetrics = yield* PerformanceMetrics;

            try {
                const size = this.calculateSize(content, summary);

                // Check memory pressure before adding entry
                const pressure = yield* memoryMonitor.checkMemoryPressure();
                if (pressure === "critical") {
                    throw new Error('Cannot cache entry due to critical memory pressure');
                }

                // Under high pressure, only accept small entries
                if (pressure === "high" && size > 100 * 1024) { // 100KB limit under high pressure
                    throw new Error('Cannot cache large entry due to high memory pressure');
                }

                const now = Date.now();
                const entry: SessionCacheEntry = {
                    content,
                    summary,
                    timestamp: now,
                    accessCount: 0,
                    lastAccessed: now,
                    size
                };

                // Remove existing entry if present
                if (this.cache.has(articleId)) {
                    const index = this.accessOrder.indexOf(articleId);
                    if (index > -1) {
                        this.accessOrder.splice(index, 1);
                    }
                }

                this.cache.set(articleId, entry);
                this.updateAccessOrder(articleId);

                // Evict if necessary
                yield* this.evictUntilUnderLimitWithMetrics(performanceMetrics);

                // Check memory pressure after adding entry
                const postPressure = yield* memoryMonitor.checkMemoryPressure();
                if (postPressure === "high" || postPressure === "critical") {
                    const usage = yield* memoryMonitor.getCurrentUsage();
                    yield* performanceMetrics.recordEvent({
                        type: "memory_pressure",
                        level: postPressure,
                        usage: usage.percentage,
                        timestamp: Date.now(),
                    });
                }
            } catch (error) {
                return yield* Effect.fail(new CacheError('set', articleId, error as Error));
            }
        }.bind(this));
    }

    evictOldest(): Effect.Effect<void, never, PerformanceMetrics> {
        return Effect.gen(function* () {
            const performanceMetrics = yield* PerformanceMetrics;

            if (this.accessOrder.length > 0) {
                const oldestId = this.accessOrder[0];
                this.cache.delete(oldestId);
                this.accessOrder.shift();
                this.stats.evictions++;

                // Record eviction event
                yield* performanceMetrics.recordEvent({
                    type: "cache_eviction",
                    articleId: oldestId,
                    reason: "size",
                    timestamp: Date.now(),
                });
            }
        }.bind(this));
    }

    clear(): Effect.Effect<void, never, PerformanceMetrics> {
        return Effect.gen(function* () {
            const performanceMetrics = yield* PerformanceMetrics;

            // Record eviction events for all entries
            for (const articleId of this.cache.keys()) {
                yield* performanceMetrics.recordEvent({
                    type: "cache_eviction",
                    articleId,
                    reason: "size", // Clear is considered a size-based eviction
                    timestamp: Date.now(),
                });
            }

            this.cache.clear();
            this.accessOrder.length = 0;
            this.stats = { hits: 0, misses: 0, evictions: 0 };
        }.bind(this));
    }

    cleanup(): Effect.Effect<number, never, PerformanceMetrics> {
        return Effect.gen(function* () {
            const performanceMetrics = yield* PerformanceMetrics;
            let removedCount = 0;
            const now = Date.now();

            for (const [articleId, entry] of this.cache.entries()) {
                if (now - entry.timestamp > this.TTL_MS) {
                    this.cache.delete(articleId);
                    const index = this.accessOrder.indexOf(articleId);
                    if (index > -1) {
                        this.accessOrder.splice(index, 1);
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
        }.bind(this));
    }

    evictByMemoryPressure(): Effect.Effect<number, never, MemoryMonitor | PerformanceMetrics> {
        return Effect.gen(function* () {
            const memoryMonitor = yield* MemoryMonitor;
            const performanceMetrics = yield* PerformanceMetrics;

            const pressure = yield* memoryMonitor.checkMemoryPressure();
            let evictCount = 0;

            // Determine how many entries to evict based on memory pressure
            switch (pressure) {
                case "medium":
                    evictCount = Math.floor(this.cache.size * 0.25); // Evict 25%
                    break;
                case "high":
                    evictCount = Math.floor(this.cache.size * 0.50); // Evict 50%
                    break;
                case "critical":
                    evictCount = Math.floor(this.cache.size * 0.75); // Evict 75%
                    break;
                default:
                    return 0; // No eviction needed under low pressure
            }

            let evicted = 0;
            while (evicted < evictCount && this.accessOrder.length > 0) {
                const oldestId = this.accessOrder[0];
                if (oldestId && this.cache.has(oldestId)) {
                    this.cache.delete(oldestId);
                    this.accessOrder.shift();
                    this.stats.evictions++;
                    evicted++;

                    // Record memory pressure eviction event
                    yield* performanceMetrics.recordEvent({
                        type: "cache_eviction",
                        articleId: oldestId,
                        reason: "memory_pressure",
                        timestamp: Date.now(),
                    });
                } else {
                    // Remove invalid entry from access order
                    this.accessOrder.shift();
                }
            }

            if (evicted > 0) {
                // Record memory pressure event
                const usage = yield* memoryMonitor.getCurrentUsage();
                yield* performanceMetrics.recordEvent({
                    type: "memory_pressure",
                    level: pressure,
                    usage: usage.percentage,
                    timestamp: Date.now(),
                });
            }

            return evicted;
        }.bind(this));
    }

    getStatistics(): Effect.Effect<CacheStatistics, never> {
        return Effect.sync(() => {
            const totalRequests = this.stats.hits + this.stats.misses;
            const hitRate = totalRequests > 0 ? this.stats.hits / totalRequests : 0;

            return {
                hits: this.stats.hits,
                misses: this.stats.misses,
                evictions: this.stats.evictions,
                totalSize: this.getCurrentSize(),
                entryCount: this.cache.size,
                hitRate
            };
        });
    }
}

// Singleton instance for session-based caching
let sessionCacheInstance: SessionCacheService | null = null;

export const getSessionCacheService = (): SessionCacheService => {
    if (!sessionCacheInstance) {
        sessionCacheInstance = new SessionCacheServiceImpl();
    }
    return sessionCacheInstance;
};

// For testing purposes
export const createSessionCacheService = (): SessionCacheService => {
    return new SessionCacheServiceImpl();
};