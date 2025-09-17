import { Readability } from "@mozilla/readability";
import DOMPurify from "dompurify";
import { Effect } from "effect";
import { parseHTML } from "linkedom";
import { ArticleError, MemoryError } from "../services/errors";
import type { ArticleSummary } from "../types";
import summarize from "./summarize";
import { KVStorage } from "../services/kv-storage";
import { AI } from "../services/ai";
import { HttpClient } from "../services/http-client";
import { MemoryMonitor, forceGarbageCollection } from "../services/memory-monitor";
import { ContentSizeManager, CONTENT_LIMITS, type ContentSizeManagerService } from "../services/content-size-manager";

// Original async function (kept for reference/migration)
export async function getArticleAndSummary(options: {
  articlesKV: KVNamespace;
  ai: Ai;
  url: string;
}) {
  // let result: ArticleSummary | null = null;

  let result = await options.articlesKV.get<ArticleSummary>(
    options.url,
    "json"
  );

  if (result) {
    return result;
  }

  const response = await fetch(options.url, {
    cf: {
      cacheTtl: 60 * 60 * 24,
      cacheEverything: true,
    },
  });
  const html = await response.text();
  const { document } = parseHTML(html);
  [...document.getElementsByTagName("img")].forEach((link) => {
    link.src = new URL(link.src, options.url).href;
  });
  [...document.getElementsByTagName("a")].forEach((link) => {
    link.href = new URL(link.href, options.url).href;
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener nofollow");
  });

  let reader: Readability | null = null;

  try {
    reader = new Readability(document);
  } catch (error) {
    console.error("Readability error", (error as Error).message, options.url);
  }

  result = {
    article: null,
    summary: null,
  };

  if (!reader) {
    await options.articlesKV.put(options.url, JSON.stringify(result));
    return result;
  }

  const article = reader?.parse();

  if (article?.content) {
    const { window } = parseHTML("");
    const purify = DOMPurify(window);
    const cleanArticle = purify.sanitize(article.content);

    console.log("Summarizing:", options.url);
    // const summary = await summarize(options.ai, options.url, cleanArticle);

    result = {
      article: cleanArticle,
      summary: "Summary unavailable.",
    };
  }

  await options.articlesKV.put(options.url, JSON.stringify(result));

  return result;
}

// Helper function to normalize URLs in HTML content
const normalizeUrls = (
  document: any,
  baseUrl: string
): Effect.Effect<void, never> =>
  Effect.sync(() => {
    // Fix image URLs
    [...document.getElementsByTagName("img")].forEach((img) => {
      img.src = new URL(img.src, baseUrl).href;
    });

    // Fix link URLs and add security attributes
    [...document.getElementsByTagName("a")].forEach((link) => {
      link.href = new URL(link.href, baseUrl).href;
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener nofollow");
    });
  });

// Helper function to parse article content using Readability with memory optimization
const parseArticleContent = (
  html: string,
  url: string
): Effect.Effect<string | null, ArticleError | MemoryError, MemoryMonitor | ContentSizeManagerService> =>
  Effect.gen(function* () {
    const memoryMonitor = yield* MemoryMonitor;
    const contentSizeManager = yield* ContentSizeManager;

    // Check memory pressure before processing
    const pressure = yield* memoryMonitor.checkMemoryPressure();
    if (pressure === "critical") {
      return yield* Effect.fail(
        new MemoryError({
          level: pressure,
          message: `Cannot parse article under critical memory pressure: ${url}`,
          currentUsage: yield* memoryMonitor.getCurrentUsage(),
        })
      );
    }

    // Validate content size before processing
    const isValidSize = yield* contentSizeManager.validateContentSize(html);
    let processableHtml = html;

    if (!isValidSize) {
      yield* Effect.logWarning(
        `Article HTML exceeds size limit (${html.length} bytes), truncating: ${url}`
      );
      processableHtml = yield* contentSizeManager.truncateContent(
        html,
        CONTENT_LIMITS.RAW_HTML_MAX
      );
    }

    // Parse HTML with memory guard
    const parseWithMemoryGuard = memoryMonitor.withMemoryGuard(
      Effect.sync(() => {
        const { document } = parseHTML(processableHtml);
        return document;
      })
    );

    const document = yield* parseWithMemoryGuard;

    // Normalize URLs first
    yield* normalizeUrls(document, url);

    // Try to create Readability instance with memory guard
    const reader = yield* memoryMonitor.withMemoryGuard(
      Effect.try({
        try: () => new Readability(document),
        catch: (error) =>
          new ArticleError({
            url,
            step: "parse",
            message: `Readability error: ${error}`,
          }),
      })
    );

    // Parse the article with memory guard
    const article = yield* memoryMonitor.withMemoryGuard(
      Effect.sync(() => reader.parse())
    );

    if (!article?.content) {
      return null;
    }

    // Check if processed content size is within limits
    if (article.content.length > CONTENT_LIMITS.PROCESSED_MAX) {
      yield* Effect.logWarning(
        `Processed article content exceeds size limit (${article.content.length} bytes), truncating: ${url}`
      );
      const truncatedContent = yield* contentSizeManager.truncateContent(
        article.content,
        CONTENT_LIMITS.PROCESSED_MAX
      );
      article.content = truncatedContent;
    }

    // Clean the HTML content with memory guard
    const cleanArticle = yield* memoryMonitor.withMemoryGuard(
      Effect.sync(() => {
        const { window } = parseHTML("");
        const purify = DOMPurify(window);
        return purify.sanitize(article.content);
      })
    );

    // Force garbage collection after processing large content
    yield* forceGarbageCollection();

    return cleanArticle;
  }).pipe(
    Effect.catchAll((error) => {
      // Log the error but don't fail for non-memory errors - return null for no content
      if (error._tag === "MemoryError") {
        return Effect.fail(error);
      }
      return Effect.as(
        Effect.logWarning(`Failed to parse article ${url}: ${error.message}`),
        null
      );
    })
  );

// New Effect-based implementation with memory optimization
export const getArticleAndSummaryEffect = (url: string) =>
  Effect.gen(function* () {
    const kvStorage = yield* KVStorage;
    const httpClient = yield* HttpClient;
    const memoryMonitor = yield* MemoryMonitor;
    // const aiService = yield* AI;

    // Step 0: Initial memory pressure check and circuit breaker
    const initialPressure = yield* memoryMonitor.circuitBreaker().pipe(
      Effect.catchTag("MemoryError", (error) => {
        // Under critical memory pressure, try to return cached result only
        return Effect.gen(function* () {
          yield* Effect.logWarning(
            `Critical memory pressure detected, attempting cache-only mode for: ${url}`
          );

          const cachedResult = yield* kvStorage
            .getArticleSummary(url)
            .pipe(Effect.catchAll(() => Effect.succeed(null)));

          if (cachedResult) {
            yield* Effect.logInfo(`Returning cached result under memory pressure: ${url}`);
            return cachedResult;
          }

          // No cached result available, fail with memory error
          return yield* Effect.fail(error);
        });
      })
    );

    // If we got here from cache-only mode, return the result
    if (typeof initialPressure !== "string") {
      return initialPressure as ArticleSummary;
    }

    // Step 1: Check cache first
    yield* Effect.logInfo(`Checking cache for article: ${url}`);
    const cachedResult = yield* kvStorage
      .getArticleSummary(url)
      .pipe(Effect.catchAll(() => Effect.succeed(null)));

    if (cachedResult) {
      yield* Effect.logInfo(`Cache hit for article: ${url}`);
      return cachedResult;
    }

    yield* Effect.logInfo(`Cache miss, fetching article: ${url}`);

    // Step 2: Memory-aware article fetching
    const fetchWithMemoryGuard = memoryMonitor.withMemoryGuard(
      httpClient.get(url, {
        cacheTtl: 60 * 60 * 24, // 24 hours
        cacheEverything: true,
        timeout: 15000, // 15s timeout for article fetching
      })
    );

    const html = yield* fetchWithMemoryGuard.pipe(
      Effect.mapError(
        (error) => {
          if (error._tag === "MemoryError") {
            return error;
          }
          return new ArticleError({
            url,
            step: "fetch",
            message: `Failed to fetch article: ${error instanceof Error ? error.message : String(error)
              }`,
            cause: error as any,
          });
        }
      )
    );

    // Step 3: Parse and clean the article content with memory monitoring
    const cleanArticle = yield* parseArticleContent(html, url).pipe(
      Effect.catchTag("MemoryError", (memoryError) => {
        // Under memory pressure during parsing, try graceful degradation
        return Effect.gen(function* () {
          yield* Effect.logWarning(
            `Memory pressure during article parsing, attempting graceful degradation: ${url}`
          );

          // Force garbage collection and retry with a smaller content limit
          yield* forceGarbageCollection();

          // Check if memory pressure has decreased
          const currentPressure = yield* memoryMonitor.checkMemoryPressure();
          if (currentPressure === "critical") {
            // Still critical, return placeholder result
            yield* Effect.logWarning(
              `Cannot process article under sustained memory pressure: ${url}`
            );
            return null;
          }

          // Try again with reduced content size
          const contentSizeManager = yield* ContentSizeManager;
          const reducedHtml = yield* contentSizeManager.truncateContent(
            html,
            CONTENT_LIMITS.RAW_HTML_MAX / 2 // Use half the normal limit
          );

          return yield* parseArticleContent(reducedHtml, url).pipe(
            Effect.catchAll(() => Effect.succeed(null))
          );
        });
      })
    );

    // Step 4: Create result object with memory monitoring
    let result: ArticleSummary;

    if (cleanArticle) {
      yield* Effect.logInfo(`Successfully parsed article: ${url}`);

      // Step 5: Generate summary (currently placeholder)
      // Note: AI summarization would also need memory guards when implemented
      // const summary = yield* memoryMonitor.withMemoryGuard(
      //   aiService.summarize(cleanArticle, url)
      // ).pipe(
      //   Effect.catchAll((error) => {
      //     return Effect.as(
      //       Effect.logWarning(
      //         `AI summarization failed for ${url}: ${
      //           error instanceof Error ? error.message : String(error)
      //         }`
      //       ),
      //       "Summary unavailable."
      //     );
      //   })
      // );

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

    // Step 6: Cache the result with memory guard
    yield* memoryMonitor.withMemoryGuard(
      kvStorage.putArticleSummary(url, result)
    ).pipe(
      Effect.catchAll((error) => {
        const errorMessage = error._tag === "MemoryError"
          ? `Memory pressure prevented caching for ${url}: ${error.message}`
          : `Failed to cache article summary for ${url}: ${error instanceof Error ? error.message : String(error)
          }`;
        return Effect.logWarning(errorMessage);
      })
    );

    // Force garbage collection after processing
    yield* forceGarbageCollection();

    return result;
  }).pipe(
    Effect.withLogSpan("getArticleAndSummary"),
    Effect.tapBoth({
      onFailure: (error) => {
        const errorMessage = error._tag === "MemoryError"
          ? `Memory error processing article ${url}: ${error.message} (${error.level} pressure)`
          : `Failed to process article ${url}: ${error instanceof Error ? error.message : String(error)
          }`;
        return Effect.logError(errorMessage);
      },
      onSuccess: (result) =>
        Effect.logInfo(
          `Successfully processed article ${url}, has content: ${!!result.article}`
        ),
    })
  );
