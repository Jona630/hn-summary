import { Context, Effect, Layer } from "effect";
import { Readability } from "@mozilla/readability";
import DOMPurify from "dompurify";
import { parseHTML } from "linkedom";
import { ArticleError, MemoryError } from "./errors";
import type { ArticleSummary } from "../types";
import { MemoryMonitor } from "./memory-monitor";
import { ContentSizeManager, CONTENT_LIMITS } from "./content-size-manager";
import { HttpClient } from "./http-client";
import { KVStorage } from "./kv-storage";

// Streaming processor service interface
export interface StreamingProcessorService {
    readonly processArticleStream: (
        url: string
    ) => Effect.Effect<ArticleSummary, ArticleError | MemoryError>;
    readonly processInChunks: <A>(
        content: string,
        processor: (chunk: string) => Effect.Effect<A, Error>
    ) => Effect.Effect<A[], Error>;
    readonly processHtmlInChunks: (
        html: string,
        baseUrl: string
    ) => Effect.Effect<string | null, ArticleError | MemoryError>;
}

// Service tag for dependency injection
export class StreamingProcessor extends Context.Tag("StreamingProcessor")<
    StreamingProcessor,
    StreamingProcessorService
>() { }

// Helper function to split content into chunks
const splitIntoChunks = (content: string, chunkSize: number): string[] => {
    const chunks: string[] = [];
    for (let i = 0; i < content.length; i += chunkSize) {
        chunks.push(content.substring(i, i + chunkSize));
    }
    return chunks;
};

// Helper function to normalize URLs in a DOM element chunk
const normalizeUrlsInChunk = (
    element: any,
    baseUrl: string
): Effect.Effect<void, never> =>
    Effect.sync(() => {
        // Fix image URLs
        const images = element.getElementsByTagName("img");
        for (let i = 0; i < images.length; i++) {
            const img = images[i];
            try {
                img.src = new URL(img.src, baseUrl).href;
            } catch {
                // Skip invalid URLs
            }
        }

        // Fix link URLs and add security attributes
        const links = element.getElementsByTagName("a");
        for (let i = 0; i < links.length; i++) {
            const link = links[i];
            try {
                link.href = new URL(link.href, baseUrl).href;
                link.setAttribute("target", "_blank");
                link.setAttribute("rel", "noopener nofollow");
            } catch {
                // Skip invalid URLs
            }
        }
    });

// Process HTML content in chunks to reduce memory usage
const processHtmlInChunks = (
    html: string,
    baseUrl: string
): Effect.Effect<string | null, ArticleError | MemoryError> =>
    Effect.gen(function* () {
        const memoryMonitor = yield* MemoryMonitor;
        const contentManager = yield* ContentSizeManager;

        // Check if content size is manageable
        const isValidSize = yield* contentManager.validateContentSize(html);

        let processableHtml = html;
        if (!isValidSize) {
            yield* Effect.logWarning(
                `HTML content exceeds size limit, truncating: ${html.length} bytes`
            );
            processableHtml = yield* contentManager.truncateContent(
                html,
                CONTENT_LIMITS.RAW_HTML_MAX
            );
        }

        // Parse the HTML document
        const { document } = parseHTML(processableHtml);

        // Process URL normalization in chunks to reduce memory pressure
        yield* memoryMonitor.withMemoryGuard(
            normalizeUrlsInChunk(document, baseUrl)
        );

        // Try to create Readability instance with memory guard
        const reader = yield* memoryMonitor.withMemoryGuard(
            Effect.try({
                try: () => new Readability(document),
                catch: (error) =>
                    new ArticleError({
                        url: baseUrl,
                        step: "parse",
                        message: `Readability error: ${error}`,
                    }),
            })
        );

        // Parse the article with memory monitoring
        const article = yield* memoryMonitor.withMemoryGuard(
            Effect.try({
                try: () => reader.parse(),
                catch: (error) =>
                    new ArticleError({
                        url: baseUrl,
                        step: "parse",
                        message: `Article parsing error: ${error}`,
                    }),
            })
        );

        if (!article?.content) {
            return null;
        }

        // Clean the HTML content in chunks
        const cleanedContent = yield* processContentCleaning(article.content);

        return cleanedContent;
    });

// Process content cleaning in a memory-efficient way
const processContentCleaning = (
    content: string
): Effect.Effect<string, ArticleError | MemoryError> =>
    Effect.gen(function* () {
        const memoryMonitor = yield* MemoryMonitor;

        // Create a new DOM window for DOMPurify
        const { window } = parseHTML("");
        const purify = DOMPurify(window);

        // Clean the content with memory monitoring
        const cleanContent = yield* memoryMonitor.withMemoryGuard(
            Effect.try({
                try: () => purify.sanitize(content),
                catch: (error) =>
                    new ArticleError({
                        url: "unknown",
                        step: "clean",
                        message: `Content cleaning error: ${error}`,
                    }),
            })
        );

        return cleanContent;
    });

// Generic function to process content in chunks
const processInChunks = <A>(
    content: string,
    processor: (chunk: string) => Effect.Effect<A, Error>
): Effect.Effect<A[], Error> =>
    Effect.gen(function* () {
        const chunks = splitIntoChunks(content, CONTENT_LIMITS.CHUNK_SIZE);
        const results: A[] = [];

        for (const chunk of chunks) {
            const result = yield* processor(chunk);
            results.push(result);

            // Add small delay between chunks to allow garbage collection
            yield* Effect.sleep(1);
        }

        return results;
    });

// Main streaming article processor
const processArticleStream = (
    url: string
): Effect.Effect<ArticleSummary, ArticleError | MemoryError> =>
    Effect.gen(function* () {
        const kvStorage = yield* KVStorage;
        const httpClient = yield* HttpClient;
        const memoryMonitor = yield* MemoryMonitor;

        // Step 1: Check memory pressure before starting
        yield* memoryMonitor.circuitBreaker();

        // Step 2: Check cache first
        yield* Effect.logInfo(`Checking cache for article: ${url}`);
        const cachedResult = yield* kvStorage
            .getArticleSummary(url)
            .pipe(Effect.catchAll(() => Effect.succeed(null)));

        if (cachedResult) {
            yield* Effect.logInfo(`Cache hit for article: ${url}`);
            return cachedResult;
        }

        yield* Effect.logInfo(`Cache miss, streaming article: ${url}`);

        // Step 3: Fetch the article HTML with streaming support
        const response = yield* httpClient
            .fetch(url, {
                cf: {
                    cacheTtl: 60 * 60 * 24, // 24 hours
                    cacheEverything: true,
                },
                timeout: 15000, // 15s timeout
            })
            .pipe(
                Effect.mapError(
                    (httpError) =>
                        new ArticleError({
                            url,
                            step: "fetch",
                            message: `Failed to fetch article: ${httpError.message}`,
                            cause: httpError,
                        })
                )
            );

        // Step 4: Read response as text with memory monitoring
        const html = yield* memoryMonitor.withMemoryGuard(
            Effect.tryPromise({
                try: () => response.text(),
                catch: (error) =>
                    new ArticleError({
                        url,
                        step: "fetch",
                        message: `Failed to read response: ${error}`,
                    }),
            })
        );

        // Step 5: Process HTML in chunks
        const cleanArticle = yield* processHtmlInChunks(html, url);

        // Step 6: Create result object
        let result: ArticleSummary;

        if (cleanArticle) {
            yield* Effect.logInfo(`Successfully processed article: ${url}`);

            result = {
                article: cleanArticle,
                summary: "Summary unavailable.",
            };
        } else {
            yield* Effect.logWarning(`No content extracted for article: ${url}`);
            result = {
                article: null,
                summary: null,
            };
        }

        // Step 7: Cache the result with memory guard
        yield* memoryMonitor.withMemoryGuard(
            kvStorage.putArticleSummary(url, result).pipe(
                Effect.catchAll((kvError) =>
                    Effect.logWarning(
                        `Failed to cache article summary for ${url}: ${kvError.message}`
                    )
                )
            )
        );

        return result;
    }).pipe(
        Effect.withLogSpan("processArticleStream"),
        Effect.tapBoth({
            onFailure: (error) =>
                Effect.logError(`Failed to stream process article ${url}: ${error.message}`),
            onSuccess: (result) =>
                Effect.logInfo(
                    `Successfully stream processed article ${url}, has content: ${!!result.article}`
                ),
        })
    );

// Service implementation
const makeStreamingProcessorService = (): StreamingProcessorService => ({
    processArticleStream,
    processInChunks,
    processHtmlInChunks,
});

// Layer for providing the streaming processor service
export const StreamingProcessorServiceLive = Layer.succeed(
    StreamingProcessor,
    makeStreamingProcessorService()
);