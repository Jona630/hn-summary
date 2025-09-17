import { Effect } from "effect";
import {
    MemoryMonitor,
    MemoryMonitorServiceLive,
    withMemoryAwareConcurrency,
    canProcessNewOperation,
    getMemorySafeConcurrency
} from "./memory-monitor";

// Example: Processing articles with memory monitoring
export const processArticlesWithMemoryMonitoring = (
    articleUrls: string[]
): Effect.Effect<string[], Error, MemoryMonitor> =>
    Effect.gen(function* () {
        const monitor = yield* MemoryMonitor;

        // Check if we can process new operations
        const canProcess = yield* canProcessNewOperation();
        if (!canProcess) {
            console.warn("Skipping article processing due to critical memory pressure");
            return [];
        }

        // Get memory-safe concurrency limit
        const safeConcurrency = yield* getMemorySafeConcurrency(3);
        console.log(`Processing ${articleUrls.length} articles with concurrency: ${safeConcurrency}`);

        // Create mock processing effects for each article
        const processingEffects = articleUrls.map(url =>
            monitor.withMemoryGuard(
                Effect.gen(function* () {
                    // Simulate article processing
                    console.log(`Processing article: ${url}`);
                    yield* Effect.sleep(100); // Simulate processing time
                    return `Processed: ${url}`;
                })
            )
        );

        // Process with memory-aware concurrency
        const results = yield* withMemoryAwareConcurrency(processingEffects, safeConcurrency);

        return results;
    });

// Example: Using circuit breaker pattern
export const safeArticleProcessing = (url: string): Effect.Effect<string, Error, MemoryMonitor> =>
    Effect.gen(function* () {
        const monitor = yield* MemoryMonitor;

        // Check circuit breaker before processing
        yield* monitor.circuitBreaker();

        // Process the article with memory guard
        const result = yield* monitor.withMemoryGuard(
            Effect.gen(function* () {
                console.log(`Safely processing: ${url}`);
                // Simulate processing
                yield* Effect.sleep(50);
                return `Safe result for: ${url}`;
            })
        );

        return result;
    });

// Example: Running the memory monitoring examples
export const runMemoryMonitoringExamples = () => {
    const program = Effect.gen(function* () {
        console.log("=== Memory Monitoring Examples ===");

        // Example 1: Process multiple articles
        const articleUrls = [
            "https://example.com/article1",
            "https://example.com/article2",
            "https://example.com/article3"
        ];

        const results = yield* processArticlesWithMemoryMonitoring(articleUrls);
        console.log("Processing results:", results);

        // Example 2: Safe processing with circuit breaker
        const safeResult = yield* safeArticleProcessing("https://example.com/important-article");
        console.log("Safe processing result:", safeResult);

        // Example 3: Check current memory status
        const monitor = yield* MemoryMonitor;
        const usage = yield* monitor.getCurrentUsage();
        const pressure = yield* monitor.checkMemoryPressure();

        console.log("Current memory usage:", usage);
        console.log("Current memory pressure:", pressure);
    });

    return Effect.provide(program, MemoryMonitorServiceLive);
};