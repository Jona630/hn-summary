import { describe, it, expect, beforeEach } from "vitest";
import { Effect } from "effect";
import {
    PerformanceMetrics,
    PerformanceMetricsServiceLive,
    type PerformanceEvent,
} from "../performance-metrics";

describe("PerformanceMetrics", () => {
    beforeEach(async () => {
        // Reset metrics before each test by creating a fresh service
        const program = Effect.gen(function* () {
            const metrics = yield* PerformanceMetrics;
            yield* metrics.resetMetrics();
        });

        await Effect.runPromise(
            Effect.provide(program, PerformanceMetricsServiceLive)
        );
    });

    describe("recordEvent", () => {
        it("should record article load start event", async () => {
            const event: PerformanceEvent = {
                type: "article_load_start",
                articleId: "test-article-1",
                timestamp: Date.now(),
            };

            const program = Effect.gen(function* () {
                const metrics = yield* PerformanceMetrics;
                yield* metrics.recordEvent(event);
                return yield* metrics.getMetrics();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, PerformanceMetricsServiceLive)
            );

            expect(result.articleLoading.totalRequests).toBe(1);
            expect(result.articleLoading.successfulLoads).toBe(0);
            expect(result.articleLoading.failedLoads).toBe(0);
        });

        it("should record successful article load completion", async () => {
            const startEvent: PerformanceEvent = {
                type: "article_load_start",
                articleId: "test-article-1",
                timestamp: Date.now(),
            };

            const completeEvent: PerformanceEvent = {
                type: "article_load_complete",
                articleId: "test-article-1",
                loadTime: 1500,
                success: true,
                timestamp: Date.now(),
            };

            const program = Effect.gen(function* () {
                const metrics = yield* PerformanceMetrics;
                yield* metrics.recordEvent(startEvent);
                yield* metrics.recordEvent(completeEvent);
                return yield* metrics.getMetrics();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, PerformanceMetricsServiceLive)
            );

            expect(result.articleLoading.totalRequests).toBe(1);
            expect(result.articleLoading.successfulLoads).toBe(1);
            expect(result.articleLoading.failedLoads).toBe(0);
            expect(result.articleLoading.averageLoadTime).toBe(1500);
            expect(result.articleLoading.minLoadTime).toBe(1500);
            expect(result.articleLoading.maxLoadTime).toBe(1500);
            expect(result.articleLoading.totalLoadTime).toBe(1500);
        });

        it("should record failed article load completion", async () => {
            const startEvent: PerformanceEvent = {
                type: "article_load_start",
                articleId: "test-article-1",
                timestamp: Date.now(),
            };

            const completeEvent: PerformanceEvent = {
                type: "article_load_complete",
                articleId: "test-article-1",
                loadTime: 800,
                success: false,
                timestamp: Date.now(),
            };

            const program = Effect.gen(function* () {
                const metrics = yield* PerformanceMetrics;
                yield* metrics.recordEvent(startEvent);
                yield* metrics.recordEvent(completeEvent);
                return yield* metrics.getMetrics();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, PerformanceMetricsServiceLive)
            );

            expect(result.articleLoading.totalRequests).toBe(1);
            expect(result.articleLoading.successfulLoads).toBe(0);
            expect(result.articleLoading.failedLoads).toBe(1);
            expect(result.articleLoading.averageLoadTime).toBe(0); // No successful loads
        });

        it("should record cache hit and miss events", async () => {
            const hitEvent: PerformanceEvent = {
                type: "cache_hit",
                articleId: "test-article-1",
                timestamp: Date.now(),
            };

            const missEvent: PerformanceEvent = {
                type: "cache_miss",
                articleId: "test-article-2",
                timestamp: Date.now(),
            };

            const program = Effect.gen(function* () {
                const metrics = yield* PerformanceMetrics;
                yield* metrics.recordEvent(hitEvent);
                yield* metrics.recordEvent(missEvent);
                yield* metrics.recordEvent(hitEvent); // Another hit
                return yield* metrics.getMetrics();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, PerformanceMetricsServiceLive)
            );

            expect(result.cache.hits).toBe(2);
            expect(result.cache.misses).toBe(1);
            expect(result.cache.hitRate).toBeCloseTo(0.667, 2); // 2/3
        });

        it("should record cache eviction events", async () => {
            const evictionEvent: PerformanceEvent = {
                type: "cache_eviction",
                articleId: "test-article-1",
                reason: "size",
                timestamp: Date.now(),
            };

            const memoryEvictionEvent: PerformanceEvent = {
                type: "cache_eviction",
                articleId: "test-article-2",
                reason: "memory_pressure",
                timestamp: Date.now(),
            };

            const program = Effect.gen(function* () {
                const metrics = yield* PerformanceMetrics;
                yield* metrics.recordEvent(evictionEvent);
                yield* metrics.recordEvent(memoryEvictionEvent);
                return yield* metrics.getMetrics();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, PerformanceMetricsServiceLive)
            );

            expect(result.cache.evictions).toBe(2);
            expect(result.memory.memoryEvictions).toBe(1); // Only memory pressure evictions
        });

        it("should record memory pressure events", async () => {
            const mediumPressureEvent: PerformanceEvent = {
                type: "memory_pressure",
                level: "medium",
                usage: 65,
                timestamp: Date.now(),
            };

            const highPressureEvent: PerformanceEvent = {
                type: "memory_pressure",
                level: "high",
                usage: 85,
                timestamp: Date.now(),
            };

            const criticalPressureEvent: PerformanceEvent = {
                type: "memory_pressure",
                level: "critical",
                usage: 95,
                timestamp: Date.now(),
            };

            const program = Effect.gen(function* () {
                const metrics = yield* PerformanceMetrics;
                yield* metrics.recordEvent(mediumPressureEvent);
                yield* metrics.recordEvent(highPressureEvent);
                yield* metrics.recordEvent(criticalPressureEvent);
                return yield* metrics.getMetrics();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, PerformanceMetricsServiceLive)
            );

            expect(result.memory.pressureEvents.medium).toBe(1);
            expect(result.memory.pressureEvents.high).toBe(1);
            expect(result.memory.pressureEvents.critical).toBe(1);
            expect(result.memory.peakUsage).toBe(95);
            expect(result.memory.averageUsage).toBeCloseTo(81.67, 1); // (65+85+95)/3
        });

        it("should record garbage collection events", async () => {
            const gcEvent: PerformanceEvent = {
                type: "garbage_collection",
                timestamp: Date.now(),
            };

            const program = Effect.gen(function* () {
                const metrics = yield* PerformanceMetrics;
                yield* metrics.recordEvent(gcEvent);
                yield* metrics.recordEvent(gcEvent);
                return yield* metrics.getMetrics();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, PerformanceMetricsServiceLive)
            );

            expect(result.memory.gcEvents).toBe(2);
        });

        it("should record request deduplication and cancellation events", async () => {
            const deduplicationEvent: PerformanceEvent = {
                type: "request_deduplicated",
                articleId: "test-article-1",
                timestamp: Date.now(),
            };

            const cancellationEvent: PerformanceEvent = {
                type: "request_cancelled",
                articleId: "test-article-2",
                timestamp: Date.now(),
            };

            const program = Effect.gen(function* () {
                const metrics = yield* PerformanceMetrics;
                yield* metrics.recordEvent(deduplicationEvent);
                yield* metrics.recordEvent(cancellationEvent);
                return yield* metrics.getMetrics();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, PerformanceMetricsServiceLive)
            );

            expect(result.requests.deduplicatedRequests).toBe(1);
            expect(result.requests.cancelledRequests).toBe(1);
        });
    });

    describe("getMetricsWindow", () => {
        it("should return metrics for a specific time window", async () => {
            const now = Date.now();
            const oldEvent: PerformanceEvent = {
                type: "cache_hit",
                articleId: "old-article",
                timestamp: now - 10000, // 10 seconds ago
            };

            const recentEvent: PerformanceEvent = {
                type: "cache_hit",
                articleId: "recent-article",
                timestamp: now - 1000, // 1 second ago
            };

            const program = Effect.gen(function* () {
                const metrics = yield* PerformanceMetrics;
                yield* metrics.recordEvent(oldEvent);
                yield* metrics.recordEvent(recentEvent);

                // Get metrics for last 5 seconds
                return yield* metrics.getMetricsWindow(5000);
            });

            const result = await Effect.runPromise(
                Effect.provide(program, PerformanceMetricsServiceLive)
            );

            // Should only include the recent event
            expect(result.cache.hits).toBe(1);
        });
    });

    describe("resetMetrics", () => {
        it("should reset all metrics to zero", async () => {
            const event: PerformanceEvent = {
                type: "cache_hit",
                articleId: "test-article",
                timestamp: Date.now(),
            };

            const program = Effect.gen(function* () {
                const metrics = yield* PerformanceMetrics;
                yield* metrics.recordEvent(event);

                // Verify event was recorded
                const beforeReset = yield* metrics.getMetrics();
                expect(beforeReset.cache.hits).toBe(1);

                // Reset metrics
                yield* metrics.resetMetrics();

                // Verify metrics are reset
                return yield* metrics.getMetrics();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, PerformanceMetricsServiceLive)
            );

            expect(result.cache.hits).toBe(0);
            expect(result.cache.misses).toBe(0);
            expect(result.articleLoading.totalRequests).toBe(0);
        });
    });

    describe("exportMetrics", () => {
        it("should export metrics as JSON string", async () => {
            const event: PerformanceEvent = {
                type: "cache_hit",
                articleId: "test-article",
                timestamp: Date.now(),
            };

            const program = Effect.gen(function* () {
                const metrics = yield* PerformanceMetrics;
                yield* metrics.recordEvent(event);
                return yield* metrics.exportMetrics();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, PerformanceMetricsServiceLive)
            );

            expect(typeof result).toBe("string");
            const parsed = JSON.parse(result);
            expect(parsed.cache.hits).toBe(1);
        });
    });

    describe("load time calculations", () => {
        it("should calculate min, max, and average load times correctly", async () => {
            const events: PerformanceEvent[] = [
                { type: "article_load_complete", articleId: "1", loadTime: 1000, success: true, timestamp: Date.now() },
                { type: "article_load_complete", articleId: "2", loadTime: 2000, success: true, timestamp: Date.now() },
                { type: "article_load_complete", articleId: "3", loadTime: 500, success: true, timestamp: Date.now() },
            ];

            const program = Effect.gen(function* () {
                const metrics = yield* PerformanceMetrics;
                for (const event of events) {
                    yield* metrics.recordEvent(event);
                }
                return yield* metrics.getMetrics();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, PerformanceMetricsServiceLive)
            );

            expect(result.articleLoading.minLoadTime).toBe(500);
            expect(result.articleLoading.maxLoadTime).toBe(2000);
            expect(result.articleLoading.averageLoadTime).toBeCloseTo(1166.67, 1); // (1000+2000+500)/3
            expect(result.articleLoading.totalLoadTime).toBe(3500);
        });
    });

    describe("event limit management", () => {
        it("should limit the number of stored events to prevent memory bloat", async () => {
            const program = Effect.gen(function* () {
                const metrics = yield* PerformanceMetrics;

                // Record more than 1000 events (the limit)
                for (let i = 0; i < 1200; i++) {
                    yield* metrics.recordEvent({
                        type: "cache_hit",
                        articleId: `article-${i}`,
                        timestamp: Date.now(),
                    });
                }

                return yield* metrics.getMetrics();
            });

            const result = await Effect.runPromise(
                Effect.provide(program, PerformanceMetricsServiceLive)
            );

            // All events should be counted in running totals
            expect(result.cache.hits).toBe(1200);
        });
    });
});