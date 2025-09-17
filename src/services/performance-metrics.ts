import { Context, Effect, Layer } from "effect";

/**
 * Performance metrics for tracking system performance
 */
export interface PerformanceMetrics {
    /** Article loading metrics */
    articleLoading: {
        totalRequests: number;
        successfulLoads: number;
        failedLoads: number;
        averageLoadTime: number;
        minLoadTime: number;
        maxLoadTime: number;
        totalLoadTime: number;
    };

    /** Cache performance metrics */
    cache: {
        hits: number;
        misses: number;
        evictions: number;
        totalSize: number;
        entryCount: number;
        hitRate: number;
        averageEntrySize: number;
    };

    /** Memory usage metrics */
    memory: {
        currentUsage: number;
        peakUsage: number;
        averageUsage: number;
        pressureEvents: {
            medium: number;
            high: number;
            critical: number;
        };
        gcEvents: number;
        memoryEvictions: number;
    };

    /** Request processing metrics */
    requests: {
        concurrent: number;
        queued: number;
        deduplicatedRequests: number;
        cancelledRequests: number;
    };
}

/**
 * Performance event types for tracking
 */
export type PerformanceEvent =
    | { type: "article_load_start"; articleId: string; timestamp: number }
    | { type: "article_load_complete"; articleId: string; loadTime: number; success: boolean; timestamp: number }
    | { type: "cache_hit"; articleId: string; timestamp: number }
    | { type: "cache_miss"; articleId: string; timestamp: number }
    | { type: "cache_eviction"; articleId: string; reason: "size" | "ttl" | "memory_pressure"; timestamp: number }
    | { type: "memory_pressure"; level: "medium" | "high" | "critical"; usage: number; timestamp: number }
    | { type: "garbage_collection"; timestamp: number }
    | { type: "request_deduplicated"; articleId: string; timestamp: number }
    | { type: "request_cancelled"; articleId: string; timestamp: number };

/**
 * Service interface for performance metrics collection
 */
export interface PerformanceMetricsService {
    /** Record a performance event */
    readonly recordEvent: (event: PerformanceEvent) => Effect.Effect<void, never>;

    /** Get current performance metrics */
    readonly getMetrics: () => Effect.Effect<PerformanceMetrics, never>;

    /** Reset all metrics */
    readonly resetMetrics: () => Effect.Effect<void, never>;

    /** Get metrics for a specific time window (in milliseconds) */
    readonly getMetricsWindow: (windowMs: number) => Effect.Effect<PerformanceMetrics, never>;

    /** Export metrics as JSON for logging/monitoring */
    readonly exportMetrics: () => Effect.Effect<string, never>;
}

/**
 * Create the service tag
 */
export class PerformanceMetricsTag extends Context.Tag("PerformanceMetrics")<
    PerformanceMetricsTag,
    PerformanceMetricsService
>() { }

/**
 * Implementation of PerformanceMetricsService
 */
const makePerformanceMetricsService = (): PerformanceMetricsService => {
    // Store events with timestamps for windowed analysis
    const events: (PerformanceEvent & { timestamp: number })[] = [];
    const MAX_EVENTS = 1000; // Keep last 1000 events to prevent memory bloat

    // Running totals for efficiency
    let runningTotals = {
        articleLoads: { total: 0, successful: 0, failed: 0, totalTime: 0, minTime: Infinity, maxTime: 0 },
        cache: { hits: 0, misses: 0, evictions: 0 },
        memory: { peakUsage: 0, totalUsage: 0, samples: 0, pressureEvents: { medium: 0, high: 0, critical: 0 }, gcEvents: 0, memoryEvictions: 0 },
        requests: { deduplicatedRequests: 0, cancelledRequests: 0 }
    };

    const addEvent = (event: PerformanceEvent): void => {
        const timestampedEvent = { ...event, timestamp: event.timestamp || Date.now() };
        events.push(timestampedEvent);

        // Keep only recent events to prevent memory bloat
        if (events.length > MAX_EVENTS) {
            events.shift();
        }

        // Update running totals
        updateRunningTotals(timestampedEvent);
    };

    const updateRunningTotals = (event: PerformanceEvent & { timestamp: number }): void => {
        switch (event.type) {
            case "article_load_start":
                runningTotals.articleLoads.total++;
                break;

            case "article_load_complete":
                if (event.success) {
                    runningTotals.articleLoads.successful++;
                    runningTotals.articleLoads.totalTime += event.loadTime;
                    runningTotals.articleLoads.minTime = Math.min(runningTotals.articleLoads.minTime, event.loadTime);
                    runningTotals.articleLoads.maxTime = Math.max(runningTotals.articleLoads.maxTime, event.loadTime);
                } else {
                    runningTotals.articleLoads.failed++;
                }
                break;

            case "cache_hit":
                runningTotals.cache.hits++;
                break;

            case "cache_miss":
                runningTotals.cache.misses++;
                break;

            case "cache_eviction":
                runningTotals.cache.evictions++;
                if (event.reason === "memory_pressure") {
                    runningTotals.memory.memoryEvictions++;
                }
                break;

            case "memory_pressure":
                runningTotals.memory.pressureEvents[event.level]++;
                runningTotals.memory.totalUsage += event.usage;
                runningTotals.memory.samples++;
                runningTotals.memory.peakUsage = Math.max(runningTotals.memory.peakUsage, event.usage);
                break;

            case "garbage_collection":
                runningTotals.memory.gcEvents++;
                break;

            case "request_deduplicated":
                runningTotals.requests.deduplicatedRequests++;
                break;

            case "request_cancelled":
                runningTotals.requests.cancelledRequests++;
                break;
        }
    };

    const calculateMetrics = (windowMs?: number): PerformanceMetrics => {
        const now = Date.now();
        const relevantEvents = windowMs
            ? events.filter(e => now - e.timestamp <= windowMs)
            : events;

        // If using a time window, recalculate from events
        if (windowMs) {
            return calculateMetricsFromEvents(relevantEvents);
        }

        // Use running totals for full metrics
        const avgLoadTime = runningTotals.articleLoads.successful > 0
            ? runningTotals.articleLoads.totalTime / runningTotals.articleLoads.successful
            : 0;

        const avgUsage = runningTotals.memory.samples > 0
            ? runningTotals.memory.totalUsage / runningTotals.memory.samples
            : 0;

        const totalCacheRequests = runningTotals.cache.hits + runningTotals.cache.misses;
        const hitRate = totalCacheRequests > 0 ? runningTotals.cache.hits / totalCacheRequests : 0;

        return {
            articleLoading: {
                totalRequests: runningTotals.articleLoads.total,
                successfulLoads: runningTotals.articleLoads.successful,
                failedLoads: runningTotals.articleLoads.failed,
                averageLoadTime: avgLoadTime,
                minLoadTime: runningTotals.articleLoads.minTime === Infinity ? 0 : runningTotals.articleLoads.minTime,
                maxLoadTime: runningTotals.articleLoads.maxTime,
                totalLoadTime: runningTotals.articleLoads.totalTime,
            },
            cache: {
                hits: runningTotals.cache.hits,
                misses: runningTotals.cache.misses,
                evictions: runningTotals.cache.evictions,
                totalSize: 0, // Will be updated by cache service
                entryCount: 0, // Will be updated by cache service
                hitRate,
                averageEntrySize: 0, // Will be calculated by cache service
            },
            memory: {
                currentUsage: 0, // Will be updated by memory monitor
                peakUsage: runningTotals.memory.peakUsage,
                averageUsage: avgUsage,
                pressureEvents: runningTotals.memory.pressureEvents,
                gcEvents: runningTotals.memory.gcEvents,
                memoryEvictions: runningTotals.memory.memoryEvictions,
            },
            requests: {
                concurrent: 0, // Will be updated by request services
                queued: 0, // Will be updated by request services
                deduplicatedRequests: runningTotals.requests.deduplicatedRequests,
                cancelledRequests: runningTotals.requests.cancelledRequests,
            },
        };
    };

    const calculateMetricsFromEvents = (eventList: (PerformanceEvent & { timestamp: number })[]): PerformanceMetrics => {
        const totals = {
            articleLoads: { total: 0, successful: 0, failed: 0, totalTime: 0, minTime: Infinity, maxTime: 0 },
            cache: { hits: 0, misses: 0, evictions: 0 },
            memory: { peakUsage: 0, totalUsage: 0, samples: 0, pressureEvents: { medium: 0, high: 0, critical: 0 }, gcEvents: 0, memoryEvictions: 0 },
            requests: { deduplicatedRequests: 0, cancelledRequests: 0 }
        };

        eventList.forEach(event => {
            switch (event.type) {
                case "article_load_start":
                    totals.articleLoads.total++;
                    break;
                case "article_load_complete":
                    if (event.success) {
                        totals.articleLoads.successful++;
                        totals.articleLoads.totalTime += event.loadTime;
                        totals.articleLoads.minTime = Math.min(totals.articleLoads.minTime, event.loadTime);
                        totals.articleLoads.maxTime = Math.max(totals.articleLoads.maxTime, event.loadTime);
                    } else {
                        totals.articleLoads.failed++;
                    }
                    break;
                case "cache_hit":
                    totals.cache.hits++;
                    break;
                case "cache_miss":
                    totals.cache.misses++;
                    break;
                case "cache_eviction":
                    totals.cache.evictions++;
                    if (event.reason === "memory_pressure") {
                        totals.memory.memoryEvictions++;
                    }
                    break;
                case "memory_pressure":
                    totals.memory.pressureEvents[event.level]++;
                    totals.memory.totalUsage += event.usage;
                    totals.memory.samples++;
                    totals.memory.peakUsage = Math.max(totals.memory.peakUsage, event.usage);
                    break;
                case "garbage_collection":
                    totals.memory.gcEvents++;
                    break;
                case "request_deduplicated":
                    totals.requests.deduplicatedRequests++;
                    break;
                case "request_cancelled":
                    totals.requests.cancelledRequests++;
                    break;
            }
        });

        const avgLoadTime = totals.articleLoads.successful > 0
            ? totals.articleLoads.totalTime / totals.articleLoads.successful
            : 0;

        const avgUsage = totals.memory.samples > 0
            ? totals.memory.totalUsage / totals.memory.samples
            : 0;

        const totalCacheRequests = totals.cache.hits + totals.cache.misses;
        const hitRate = totalCacheRequests > 0 ? totals.cache.hits / totalCacheRequests : 0;

        return {
            articleLoading: {
                totalRequests: totals.articleLoads.total,
                successfulLoads: totals.articleLoads.successful,
                failedLoads: totals.articleLoads.failed,
                averageLoadTime: avgLoadTime,
                minLoadTime: totals.articleLoads.minTime === Infinity ? 0 : totals.articleLoads.minTime,
                maxLoadTime: totals.articleLoads.maxTime,
                totalLoadTime: totals.articleLoads.totalTime,
            },
            cache: {
                hits: totals.cache.hits,
                misses: totals.cache.misses,
                evictions: totals.cache.evictions,
                totalSize: 0,
                entryCount: 0,
                hitRate,
                averageEntrySize: 0,
            },
            memory: {
                currentUsage: 0,
                peakUsage: totals.memory.peakUsage,
                averageUsage: avgUsage,
                pressureEvents: totals.memory.pressureEvents,
                gcEvents: totals.memory.gcEvents,
                memoryEvictions: totals.memory.memoryEvictions,
            },
            requests: {
                concurrent: 0,
                queued: 0,
                deduplicatedRequests: totals.requests.deduplicatedRequests,
                cancelledRequests: totals.requests.cancelledRequests,
            },
        };
    };

    return {
        recordEvent: (event: PerformanceEvent) =>
            Effect.sync(() => {
                addEvent(event);
            }),

        getMetrics: () =>
            Effect.sync(() => calculateMetrics()),

        resetMetrics: () =>
            Effect.sync(() => {
                events.length = 0;
                runningTotals = {
                    articleLoads: { total: 0, successful: 0, failed: 0, totalTime: 0, minTime: Infinity, maxTime: 0 },
                    cache: { hits: 0, misses: 0, evictions: 0 },
                    memory: { peakUsage: 0, totalUsage: 0, samples: 0, pressureEvents: { medium: 0, high: 0, critical: 0 }, gcEvents: 0, memoryEvictions: 0 },
                    requests: { deduplicatedRequests: 0, cancelledRequests: 0 }
                };
            }),

        getMetricsWindow: (windowMs: number) =>
            Effect.sync(() => calculateMetrics(windowMs)),

        exportMetrics: () =>
            Effect.sync(() => {
                const metrics = calculateMetrics();
                return JSON.stringify(metrics, null, 2);
            }),
    };
};

/**
 * Layer for providing the PerformanceMetrics service
 */
export const PerformanceMetricsServiceLive = Layer.effect(
    PerformanceMetricsTag,
    Effect.sync(() => makePerformanceMetricsService())
);

// Export the service for easier access
export const PerformanceMetrics = PerformanceMetricsTag;