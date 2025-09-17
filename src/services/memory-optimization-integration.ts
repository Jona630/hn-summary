import { Context, Effect, Layer, Schedule } from "effect";
import { MemoryMonitor, forceGarbageCollection } from "./memory-monitor";
import { PerformanceMetrics } from "./performance-metrics";
import { MemoryAwareCache } from "./memory-aware-cache";
import { SessionCacheService, getSessionCacheService } from "./session-cache";

/**
 * Configuration for memory optimization
 */
export interface MemoryOptimizationConfig {
    /** Interval for automatic memory monitoring (in milliseconds) */
    monitoringInterval: number;
    /** Interval for automatic cache cleanup (in milliseconds) */
    cleanupInterval: number;
    /** Interval for performance metrics logging (in milliseconds) */
    metricsLoggingInterval: number;
    /** Enable automatic garbage collection under memory pressure */
    enableAutoGC: boolean;
    /** Enable automatic cache eviction under memory pressure */
    enableAutoEviction: boolean;
}

/**
 * Default configuration
 */
const DEFAULT_CONFIG: MemoryOptimizationConfig = {
    monitoringInterval: 30000, // 30 seconds
    cleanupInterval: 300000, // 5 minutes
    metricsLoggingInterval: 60000, // 1 minute
    enableAutoGC: true,
    enableAutoEviction: true,
};

/**
 * Memory optimization statistics
 */
export interface MemoryOptimizationStats {
    /** Current memory usage */
    currentMemoryUsage: {
        used: number;
        available: number;
        percentage: number;
        pressure: string;
    };
    /** Cache statistics */
    cacheStats: {
        totalSize: number;
        entryCount: number;
        hitRate: number;
        memoryPressureEvictions: number;
    };
    /** Performance metrics summary */
    performanceMetrics: {
        averageLoadTime: number;
        successRate: number;
        totalRequests: number;
        gcEvents: number;
    };
    /** Optimization actions taken */
    optimizationActions: {
        autoEvictions: number;
        gcTriggers: number;
        cleanupRuns: number;
    };
}

/**
 * Service interface for memory optimization integration
 */
export interface MemoryOptimizationService {
    /** Start automatic memory monitoring and optimization */
    readonly startMonitoring: (config?: Partial<MemoryOptimizationConfig>) => Effect.Effect<void, never>;

    /** Stop automatic monitoring */
    readonly stopMonitoring: () => Effect.Effect<void, never>;

    /** Perform immediate memory optimization */
    readonly optimizeMemory: () => Effect.Effect<number, never>; // Returns number of actions taken

    /** Get current optimization statistics */
    readonly getStats: () => Effect.Effect<MemoryOptimizationStats, never>;

    /** Force cleanup of expired cache entries */
    readonly forceCleanup: () => Effect.Effect<number, never>; // Returns number of entries cleaned

    /** Log current performance metrics */
    readonly logMetrics: () => Effect.Effect<void, never>;
}

/**
 * Create the service tag
 */
export class MemoryOptimization extends Context.Tag("MemoryOptimization")<
    MemoryOptimization,
    MemoryOptimizationService
>() { }

/**
 * Implementation of MemoryOptimizationService
 */
const makeMemoryOptimizationService = (): MemoryOptimizationService => {
    let monitoringFiber: any = null;
    let cleanupFiber: any = null;
    let metricsLoggingFiber: any = null;

    // Track optimization actions
    let optimizationStats = {
        autoEvictions: 0,
        gcTriggers: 0,
        cleanupRuns: 0,
    };

    const performMemoryOptimization = (): Effect.Effect<number, never, MemoryMonitor | MemoryAwareCache | PerformanceMetrics> =>
        Effect.gen(function* () {
            const memoryMonitor = yield* MemoryMonitor;
            const cache = yield* MemoryAwareCache;
            const performanceMetrics = yield* PerformanceMetrics;

            let actionsCount = 0;

            // Check current memory pressure
            const pressure = yield* memoryMonitor.checkMemoryPressure();
            const usage = yield* memoryMonitor.getCurrentUsage();

            yield* Effect.logInfo(`Memory optimization check: ${pressure} pressure (${usage.percentage.toFixed(1)}%)`);

            // Take action based on memory pressure
            switch (pressure) {
                case "medium":
                case "high":
                case "critical":
                    // Evict cache entries based on memory pressure
                    const evicted = yield* cache.evictByMemoryPressure();
                    if (evicted > 0) {
                        optimizationStats.autoEvictions += evicted;
                        actionsCount++;
                        yield* Effect.logInfo(`Auto-evicted ${evicted} cache entries due to ${pressure} memory pressure`);
                    }

                    // Force garbage collection under high/critical pressure
                    if (pressure === "high" || pressure === "critical") {
                        yield* forceGarbageCollection();
                        optimizationStats.gcTriggers++;
                        actionsCount++;
                        yield* Effect.logInfo(`Triggered garbage collection due to ${pressure} memory pressure`);

                        // Record GC event
                        yield* performanceMetrics.recordEvent({
                            type: "garbage_collection",
                            timestamp: Date.now(),
                        });
                    }
                    break;

                default:
                    // Low pressure - no action needed
                    break;
            }

            return actionsCount;
        });

    const performCacheCleanup = (): Effect.Effect<number, never, MemoryAwareCache> =>
        Effect.gen(function* () {
            const cache = yield* MemoryAwareCache;

            const cleaned = yield* cache.cleanup();
            if (cleaned > 0) {
                optimizationStats.cleanupRuns++;
                yield* Effect.logInfo(`Cleaned up ${cleaned} expired cache entries`);
            }

            return cleaned;
        });

    const logPerformanceMetrics = (): Effect.Effect<void, never, PerformanceMetrics> =>
        Effect.gen(function* () {
            const performanceMetrics = yield* PerformanceMetrics;
            const metrics = yield* performanceMetrics.getMetrics();

            const summary = {
                memory: {
                    currentUsage: metrics.memory.currentUsage,
                    peakUsage: metrics.memory.peakUsage,
                    averageUsage: metrics.memory.averageUsage,
                    pressureEvents: metrics.memory.pressureEvents,
                    gcEvents: metrics.memory.gcEvents,
                },
                cache: {
                    hitRate: metrics.cache.hitRate,
                    totalSize: metrics.cache.totalSize,
                    entryCount: metrics.cache.entryCount,
                    evictions: metrics.cache.evictions,
                },
                articles: {
                    totalRequests: metrics.articleLoading.totalRequests,
                    successfulLoads: metrics.articleLoading.successfulLoads,
                    averageLoadTime: metrics.articleLoading.averageLoadTime,
                },
                requests: {
                    deduplicatedRequests: metrics.requests.deduplicatedRequests,
                    cancelledRequests: metrics.requests.cancelledRequests,
                },
            };

            yield* Effect.logInfo(`Performance metrics: ${JSON.stringify(summary, null, 2)}`);
        });

    return {
        startMonitoring: (configOverrides?: Partial<MemoryOptimizationConfig>) =>
            Effect.gen(function* () {
                const config = { ...DEFAULT_CONFIG, ...configOverrides };

                yield* Effect.logInfo(`Starting memory optimization monitoring with config: ${JSON.stringify(config)}`);

                // Start memory monitoring fiber
                if (config.enableAutoEviction || config.enableAutoGC) {
                    monitoringFiber = yield* Effect.fork(
                        performMemoryOptimization().pipe(
                            Effect.repeat(Schedule.fixed(config.monitoringInterval)),
                            Effect.catchAll((error) =>
                                Effect.logError(`Memory monitoring error: ${error}`)
                            )
                        )
                    );
                }

                // Start cache cleanup fiber
                cleanupFiber = yield* Effect.fork(
                    performCacheCleanup().pipe(
                        Effect.repeat(Schedule.fixed(config.cleanupInterval)),
                        Effect.catchAll((error) =>
                            Effect.logError(`Cache cleanup error: ${error}`)
                        )
                    )
                );

                // Start metrics logging fiber
                metricsLoggingFiber = yield* Effect.fork(
                    logPerformanceMetrics().pipe(
                        Effect.repeat(Schedule.fixed(config.metricsLoggingInterval)),
                        Effect.catchAll((error) =>
                            Effect.logError(`Metrics logging error: ${error}`)
                        )
                    )
                );

                yield* Effect.logInfo("Memory optimization monitoring started");
            }),

        stopMonitoring: () =>
            Effect.gen(function* () {
                if (monitoringFiber) {
                    yield* Effect.interrupt(monitoringFiber);
                    monitoringFiber = null;
                }

                if (cleanupFiber) {
                    yield* Effect.interrupt(cleanupFiber);
                    cleanupFiber = null;
                }

                if (metricsLoggingFiber) {
                    yield* Effect.interrupt(metricsLoggingFiber);
                    metricsLoggingFiber = null;
                }

                yield* Effect.logInfo("Memory optimization monitoring stopped");
            }),

        optimizeMemory: () => performMemoryOptimization(),

        getStats: () =>
            Effect.gen(function* () {
                const memoryMonitor = yield* MemoryMonitor;
                const cache = yield* MemoryAwareCache;
                const performanceMetrics = yield* PerformanceMetrics;

                const usage = yield* memoryMonitor.getCurrentUsage();
                const pressure = yield* memoryMonitor.checkMemoryPressure();
                const cacheStats = yield* cache.getStatistics();
                const metrics = yield* performanceMetrics.getMetrics();

                const successRate = metrics.articleLoading.totalRequests > 0
                    ? metrics.articleLoading.successfulLoads / metrics.articleLoading.totalRequests
                    : 0;

                return {
                    currentMemoryUsage: {
                        used: usage.used,
                        available: usage.available,
                        percentage: usage.percentage,
                        pressure,
                    },
                    cacheStats: {
                        totalSize: cacheStats.totalSize,
                        entryCount: cacheStats.entryCount,
                        hitRate: cacheStats.hitRate,
                        memoryPressureEvictions: cacheStats.memoryPressureEvictions,
                    },
                    performanceMetrics: {
                        averageLoadTime: metrics.articleLoading.averageLoadTime,
                        successRate,
                        totalRequests: metrics.articleLoading.totalRequests,
                        gcEvents: metrics.memory.gcEvents,
                    },
                    optimizationActions: optimizationStats,
                };
            }),

        forceCleanup: () => performCacheCleanup(),

        logMetrics: () => logPerformanceMetrics(),
    };
};

/**
 * Layer for providing the MemoryOptimization service
 */
export const MemoryOptimizationServiceLive = Layer.succeed(
    MemoryOptimization,
    makeMemoryOptimizationService()
);

/**
 * Convenience function to start memory optimization with default settings
 */
export const startMemoryOptimization = (config?: Partial<MemoryOptimizationConfig>) =>
    Effect.gen(function* () {
        const memoryOptimization = yield* MemoryOptimization;
        yield* memoryOptimization.startMonitoring(config);
    });

/**
 * Convenience function to get memory optimization statistics
 */
export const getMemoryOptimizationStats = () =>
    Effect.gen(function* () {
        const memoryOptimization = yield* MemoryOptimization;
        return yield* memoryOptimization.getStats();
    });

/**
 * Convenience function to perform immediate memory optimization
 */
export const optimizeMemoryNow = () =>
    Effect.gen(function* () {
        const memoryOptimization = yield* MemoryOptimization;
        return yield* memoryOptimization.optimizeMemory();
    });