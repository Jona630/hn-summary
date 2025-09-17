import { describe, it, expect, beforeEach, vi } from "vitest";
import { Effect } from "effect";
import {
    MemoryMonitor,
    MemoryMonitorServiceLive,
    MemoryUsage,
    MemoryPressureLevel,
    withMemoryAwareConcurrency,
    canProcessNewOperation,
    getMemorySafeConcurrency,
    forceGarbageCollection,
    memoryPressureDelay
} from "../memory-monitor";
import { MemoryError } from "../errors";

// Mock performance.memory for testing
const mockPerformanceMemory = (usedJSHeapSize: number) => {
    const mockPerformance = {
        memory: {
            usedJSHeapSize,
            totalJSHeapSize: 128 * 1024 * 1024, // 128MB
            jsHeapSizeLimit: 128 * 1024 * 1024
        }
    };

    vi.stubGlobal('performance', mockPerformance);
};

describe("MemoryMonitor", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.unstubAllGlobals();
    });

    describe("getCurrentUsage", () => {
        it("should return memory usage when performance.memory is available", async () => {
            const usedMemory = 50 * 1024 * 1024; // 50MB
            mockPerformanceMemory(usedMemory);

            const program = Effect.gen(function* () {
                const monitor = yield* MemoryMonitor;
                return yield* monitor.getCurrentUsage();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result.used).toBe(usedMemory);
            expect(result.available).toBe(128 * 1024 * 1024 - usedMemory);
            expect(result.percentage).toBeCloseTo(39.06, 1); // ~39%
        });

        it("should return fallback estimation when performance.memory is not available", async () => {
            // Don't mock performance.memory to simulate unavailability

            const program = Effect.gen(function* () {
                const monitor = yield* MemoryMonitor;
                return yield* monitor.getCurrentUsage();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result.percentage).toBe(10); // Fallback 10%
            expect(result.used).toBe(128 * 1024 * 1024 * 0.1);
        });
    });

    describe("checkMemoryPressure", () => {
        it("should return 'low' pressure for usage below 60%", async () => {
            mockPerformanceMemory(50 * 1024 * 1024); // ~39%

            const program = Effect.gen(function* () {
                const monitor = yield* MemoryMonitor;
                return yield* monitor.checkMemoryPressure();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result).toBe("low");
        });

        it("should return 'medium' pressure for usage between 60-80%", async () => {
            mockPerformanceMemory(90 * 1024 * 1024); // ~70%

            const program = Effect.gen(function* () {
                const monitor = yield* MemoryMonitor;
                return yield* monitor.checkMemoryPressure();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result).toBe("medium");
        });

        it("should return 'high' pressure for usage between 80-90%", async () => {
            mockPerformanceMemory(110 * 1024 * 1024); // ~86%

            const program = Effect.gen(function* () {
                const monitor = yield* MemoryMonitor;
                return yield* monitor.checkMemoryPressure();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result).toBe("high");
        });

        it("should return 'critical' pressure for usage above 90%", async () => {
            mockPerformanceMemory(120 * 1024 * 1024); // ~94%

            const program = Effect.gen(function* () {
                const monitor = yield* MemoryMonitor;
                return yield* monitor.checkMemoryPressure();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result).toBe("critical");
        });
    });

    describe("withMemoryGuard", () => {
        it("should execute effect successfully under normal memory conditions", async () => {
            mockPerformanceMemory(50 * 1024 * 1024); // ~39% - low pressure

            const testEffect = Effect.succeed("test result");

            const program = Effect.gen(function* () {
                const monitor = yield* MemoryMonitor;
                return yield* monitor.withMemoryGuard(testEffect);
            });

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result).toBe("test result");
        });

        it("should fail with MemoryError under critical memory pressure", async () => {
            mockPerformanceMemory(120 * 1024 * 1024); // ~94% - critical pressure

            const testEffect = Effect.succeed("test result");

            const program = Effect.gen(function* () {
                const monitor = yield* MemoryMonitor;
                return yield* monitor.withMemoryGuard(testEffect);
            });

            await expect(
                Effect.runPromise(Effect.provide(program, MemoryMonitorServiceLive))
            ).rejects.toThrow("Memory usage critical");
        });

        it("should log warning when memory pressure increases during execution", async () => {
            const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => { });

            // Start with medium pressure
            mockPerformanceMemory(90 * 1024 * 1024); // ~70%

            const testEffect = Effect.sync(() => {
                // Simulate memory increase during execution
                mockPerformanceMemory(110 * 1024 * 1024); // ~86% - high pressure
                return "test result";
            });

            const program = Effect.gen(function* () {
                const monitor = yield* MemoryMonitor;
                return yield* monitor.withMemoryGuard(testEffect);
            });

            await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(consoleSpy).toHaveBeenCalledWith(
                expect.stringContaining("Memory pressure increased to high"),
                expect.any(Object)
            );

            consoleSpy.mockRestore();
        });
    });

    describe("circuitBreaker", () => {
        it("should return pressure level under normal conditions", async () => {
            mockPerformanceMemory(50 * 1024 * 1024); // ~39% - low pressure

            const program = Effect.gen(function* () {
                const monitor = yield* MemoryMonitor;
                return yield* monitor.circuitBreaker();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result).toBe("low");
        });

        it("should fail with MemoryError under critical pressure", async () => {
            mockPerformanceMemory(120 * 1024 * 1024); // ~94% - critical pressure

            const program = Effect.gen(function* () {
                const monitor = yield* MemoryMonitor;
                return yield* monitor.circuitBreaker();
            });

            await expect(
                Effect.runPromise(Effect.provide(program, MemoryMonitorServiceLive))
            ).rejects.toThrow("circuit breaker activated");
        });
    });

    describe("withMemoryAwareConcurrency", () => {
        it("should process effects with normal concurrency under low pressure", async () => {
            mockPerformanceMemory(50 * 1024 * 1024); // ~39% - low pressure

            const effects = [
                Effect.succeed("result1"),
                Effect.succeed("result2"),
                Effect.succeed("result3")
            ];

            const program = withMemoryAwareConcurrency(effects, 2);

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result).toEqual(["result1", "result2", "result3"]);
        });

        it("should reduce concurrency under high memory pressure", async () => {
            mockPerformanceMemory(110 * 1024 * 1024); // ~86% - high pressure

            const effects = [
                Effect.succeed("result1"),
                Effect.succeed("result2")
            ];

            const program = withMemoryAwareConcurrency(effects, 2);

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result).toEqual(["result1", "result2"]);
        });

        it("should fail under critical memory pressure", async () => {
            mockPerformanceMemory(120 * 1024 * 1024); // ~94% - critical pressure

            const effects = [Effect.succeed("result1")];

            const program = withMemoryAwareConcurrency(effects, 2);

            await expect(
                Effect.runPromise(Effect.provide(program, MemoryMonitorServiceLive))
            ).rejects.toThrow("Cannot process concurrent operations under critical memory pressure");
        });
    });

    describe("canProcessNewOperation", () => {
        it("should return true under non-critical pressure", async () => {
            mockPerformanceMemory(110 * 1024 * 1024); // ~86% - high but not critical

            const program = canProcessNewOperation();

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result).toBe(true);
        });

        it("should return false under critical pressure", async () => {
            mockPerformanceMemory(120 * 1024 * 1024); // ~94% - critical pressure

            const program = canProcessNewOperation();

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result).toBe(false);
        });
    });

    describe("getMemorySafeConcurrency", () => {
        it("should return full concurrency under low pressure", async () => {
            mockPerformanceMemory(50 * 1024 * 1024); // ~39% - low pressure

            const program = getMemorySafeConcurrency(4);

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result).toBe(4);
        });

        it("should return reduced concurrency under medium pressure", async () => {
            mockPerformanceMemory(90 * 1024 * 1024); // ~70% - medium pressure

            const program = getMemorySafeConcurrency(4);

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result).toBe(2); // Half of max concurrency
        });

        it("should return 1 under high pressure", async () => {
            mockPerformanceMemory(110 * 1024 * 1024); // ~86% - high pressure

            const program = getMemorySafeConcurrency(4);

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result).toBe(1);
        });

        it("should return 0 under critical pressure", async () => {
            mockPerformanceMemory(120 * 1024 * 1024); // ~94% - critical pressure

            const program = getMemorySafeConcurrency(4);

            const result = await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            expect(result).toBe(0);
        });
    });

    describe("forceGarbageCollection", () => {
        it("should call global.gc when available", async () => {
            const mockGc = vi.fn();
            vi.stubGlobal('global', { gc: mockGc });

            await Effect.runPromise(forceGarbageCollection());

            expect(mockGc).toHaveBeenCalled();
        });

        it("should not throw when global.gc is not available", async () => {
            // Don't mock global.gc to simulate unavailability

            await expect(Effect.runPromise(forceGarbageCollection())).resolves.toBeUndefined();
        });
    });

    describe("memoryPressureDelay", () => {
        it("should not delay under low pressure", async () => {
            mockPerformanceMemory(50 * 1024 * 1024); // ~39% - low pressure

            const start = Date.now();
            const program = memoryPressureDelay();

            await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            const elapsed = Date.now() - start;
            expect(elapsed).toBeLessThan(10); // Should be nearly instant
        });

        it("should delay under medium pressure", async () => {
            mockPerformanceMemory(90 * 1024 * 1024); // ~70% - medium pressure

            const start = Date.now();
            const program = memoryPressureDelay();

            await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            const elapsed = Date.now() - start;
            expect(elapsed).toBeGreaterThanOrEqual(45); // Should delay ~50ms
        });

        it("should delay longer under high pressure", async () => {
            mockPerformanceMemory(110 * 1024 * 1024); // ~86% - high pressure

            const start = Date.now();
            const program = memoryPressureDelay();

            await Effect.runPromise(
                Effect.provide(program, MemoryMonitorServiceLive)
            );

            const elapsed = Date.now() - start;
            expect(elapsed).toBeGreaterThanOrEqual(95); // Should delay ~100ms
        });
    });
});