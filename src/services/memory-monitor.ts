import { Context, Effect, Layer } from "effect";
import { MemoryError } from "./errors";

// Memory usage information
export type MemoryUsage = {
    readonly used: number;
    readonly available: number;
    readonly percentage: number;
};

// Memory pressure levels
export type MemoryPressureLevel = "low" | "medium" | "high" | "critical";

// Memory thresholds (in percentage)
const MEMORY_THRESHOLDS = {
    MEDIUM: 60,
    HIGH: 80,
    CRITICAL: 90,
} as const;

// CloudFlare Worker memory limit (128MB)
const WORKER_MEMORY_LIMIT = 128 * 1024 * 1024; // 128MB in bytes

// Memory Monitor service interface
export interface MemoryMonitorService {
    readonly getCurrentUsage: () => Effect.Effect<MemoryUsage, never>;
    readonly checkMemoryPressure: () => Effect.Effect<MemoryPressureLevel, never>;
    readonly withMemoryGuard: <A, E, R>(
        effect: Effect.Effect<A, E, R>
    ) => Effect.Effect<A, E | MemoryError, R>;
    readonly circuitBreaker: () => Effect.Effect<MemoryPressureLevel, MemoryError>;
}

// Create the service tag
export class MemoryMonitor extends Context.Tag("MemoryMonitor")<
    MemoryMonitor,
    MemoryMonitorService
>() { }

// Get current memory usage
const getCurrentMemoryUsage = (): MemoryUsage => {
    // In CloudFlare Workers, we estimate memory usage based on performance.memory
    // This is an approximation since we don't have direct access to heap size
    const memInfo = (performance as any).memory;

    if (memInfo) {
        const used = memInfo.usedJSHeapSize || 0;
        const available = Math.max(0, WORKER_MEMORY_LIMIT - used);
        const percentage = Math.min(100, (used / WORKER_MEMORY_LIMIT) * 100);

        return {
            used,
            available,
            percentage,
        };
    }

    // Fallback estimation if performance.memory is not available
    // This is a rough estimate based on typical CloudFlare Worker behavior
    const estimatedUsed = WORKER_MEMORY_LIMIT * 0.1; // Assume 10% baseline usage
    return {
        used: estimatedUsed,
        available: WORKER_MEMORY_LIMIT - estimatedUsed,
        percentage: 10,
    };
};

// Determine memory pressure level based on usage
const getMemoryPressureLevel = (usage: MemoryUsage): MemoryPressureLevel => {
    if (usage.percentage >= MEMORY_THRESHOLDS.CRITICAL) {
        return "critical";
    }
    if (usage.percentage >= MEMORY_THRESHOLDS.HIGH) {
        return "high";
    }
    if (usage.percentage >= MEMORY_THRESHOLDS.MEDIUM) {
        return "medium";
    }
    return "low";
};

// Implementation
const makeMemoryMonitorService = (): MemoryMonitorService => ({
    getCurrentUsage: () => Effect.sync(() => getCurrentMemoryUsage()),

    checkMemoryPressure: () =>
        Effect.sync(() => {
            const usage = getCurrentMemoryUsage();
            return getMemoryPressureLevel(usage);
        }),

    withMemoryGuard: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
            // Check memory before executing the effect
            const usage = yield* Effect.sync(() => getCurrentMemoryUsage());
            const pressure = getMemoryPressureLevel(usage);

            // If memory pressure is critical, fail immediately
            if (pressure === "critical") {
                return yield* Effect.fail(
                    new MemoryError({
                        level: pressure,
                        message: "Memory usage critical - operation blocked",
                        currentUsage: usage,
                    })
                );
            }

            // Execute the effect
            const result = yield* effect;

            // Check memory after execution and log if pressure increased
            const postUsage = yield* Effect.sync(() => getCurrentMemoryUsage());
            const postPressure = getMemoryPressureLevel(postUsage);

            // If memory pressure increased significantly, log a warning
            if (postPressure === "high" && pressure !== "high") {
                console.warn(
                    `Memory pressure increased to ${postPressure} after operation`,
                    { before: usage, after: postUsage }
                );
            }

            return result;
        }),

    circuitBreaker: () =>
        Effect.gen(function* () {
            const usage = yield* Effect.sync(() => getCurrentMemoryUsage());
            const pressure = getMemoryPressureLevel(usage);

            if (pressure === "critical") {
                return yield* Effect.fail(
                    new MemoryError({
                        level: pressure,
                        message: "Memory circuit breaker activated - system under critical memory pressure",
                        currentUsage: usage,
                    })
                );
            }

            return pressure;
        }),
});

// Layer for providing the memory monitor service
export const MemoryMonitorServiceLive = Layer.succeed(
    MemoryMonitor,
    makeMemoryMonitorService()
);

// Utility functions for memory management
export const forceGarbageCollection = (): Effect.Effect<void, never> =>
    Effect.sync(() => {
        // Trigger garbage collection if available (not available in all environments)
        if (typeof global !== "undefined" && (global as any).gc) {
            (global as any).gc();
        }
    });

// Memory-aware concurrency limiter
export const withMemoryAwareConcurrency = <A, E, R>(
    effects: Effect.Effect<A, E, R>[],
    maxConcurrency: number = 2
): Effect.Effect<A[], E | MemoryError, R | MemoryMonitor> =>
    Effect.gen(function* () {
        const monitor = yield* MemoryMonitor;

        // Check initial memory pressure
        const pressure = yield* monitor.checkMemoryPressure();

        // Adjust concurrency based on memory pressure
        let adjustedConcurrency = maxConcurrency;
        if (pressure === "high") {
            adjustedConcurrency = 1;
        } else if (pressure === "critical") {
            return yield* Effect.fail(
                new MemoryError({
                    level: pressure,
                    message: "Cannot process concurrent operations under critical memory pressure",
                    currentUsage: yield* monitor.getCurrentUsage(),
                })
            );
        }

        // Process effects with adjusted concurrency
        const results: A[] = [];
        for (let i = 0; i < effects.length; i += adjustedConcurrency) {
            const batch = effects.slice(i, i + adjustedConcurrency);
            const batchResults = yield* Effect.all(
                batch.map((effect) => monitor.withMemoryGuard(effect)),
                { concurrency: adjustedConcurrency }
            );
            results.push(...batchResults);

            // Force garbage collection between batches
            yield* forceGarbageCollection();
        }

        return results;
    });
// Additional utility functions for memory optimization

// Check if memory pressure allows for new operations
export const canProcessNewOperation = (): Effect.Effect<boolean, never, MemoryMonitor> =>
    Effect.gen(function* () {
        const monitor = yield* MemoryMonitor;
        const pressure = yield* monitor.checkMemoryPressure();
        return pressure !== "critical";
    });

// Get memory-safe concurrency limit based on current pressure
export const getMemorySafeConcurrency = (maxConcurrency: number = 2): Effect.Effect<number, never, MemoryMonitor> =>
    Effect.gen(function* () {
        const monitor = yield* MemoryMonitor;
        const pressure = yield* monitor.checkMemoryPressure();

        switch (pressure) {
            case "critical":
                return 0; // No concurrent operations
            case "high":
                return 1; // Single operation only
            case "medium":
                return Math.max(1, Math.floor(maxConcurrency / 2)); // Reduced concurrency
            default:
                return maxConcurrency; // Normal concurrency
        }
    });

// Memory pressure aware delay - longer delays under higher pressure
export const memoryPressureDelay = (): Effect.Effect<void, never, MemoryMonitor> =>
    Effect.gen(function* () {
        const monitor = yield* MemoryMonitor;
        const pressure = yield* monitor.checkMemoryPressure();

        const delayMs = pressure === "high" ? 100 : pressure === "medium" ? 50 : 0;

        if (delayMs > 0) {
            yield* Effect.sleep(delayMs);
        }
    });