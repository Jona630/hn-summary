import { Effect } from "effect";
import { FeedError } from "../services/errors";
import type { FeedEntry } from "@extractus/feed-extractor";

/**
 * RSS Metadata interface representing essential information from RSS feeds
 * without the full article content
 */
export interface RSSMetadata {
    /** Unique identifier generated from the article URL */
    id: string;
    /** Article title */
    title: string;
    /** Original article URL */
    url: string;
    /** Brief description or excerpt from RSS feed */
    description?: string;
    /** Publication date */
    pubDate?: Date;
    /** Source identifier */
    source: "hackernews" | "theverge";
    /** Comments URL (for Hacker News) */
    commentsUrl?: string;
}

/**
 * Service interface for RSS metadata extraction
 */
export interface RSSMetadataService {
    /**
     * Extract metadata from RSS feed entries
     */
    extractMetadata(entries: FeedEntry[], source: RSSMetadata["source"]): Effect.Effect<RSSMetadata[], FeedError>;

    /**
     * Process a single feed entry to extract metadata
     */
    processEntry(entry: FeedEntry, source: RSSMetadata["source"]): Effect.Effect<RSSMetadata, FeedError>;

    /**
     * Generate unique ID from URL using SHA-256 hash
     */
    generateId(url: string): Effect.Effect<string, never>;
}

/**
 * Generate a unique ID from URL using SHA-256 hash
 */
export const generateArticleId = (url: string): Effect.Effect<string, never> =>
    Effect.gen(function* () {
        // Use Web Crypto API to generate SHA-256 hash
        const encoder = new TextEncoder();
        const data = encoder.encode(url);
        const hashBuffer = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", data));
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        const hashHex = hashArray.map(b => b.toString(16).padStart(2, "0")).join("");
        return hashHex;
    }).pipe(
        Effect.withLogSpan("generateArticleId"),
        Effect.tap((id) => Effect.logDebug(`Generated ID ${id} for URL: ${url}`))
    );

/**
 * Process a single RSS feed entry to extract metadata only
 */
export const processRSSEntry = (
    entry: FeedEntry,
    source: RSSMetadata["source"]
): Effect.Effect<RSSMetadata, FeedError> =>
    Effect.gen(function* () {
        // Validate required fields
        if (!entry.link) {
            return yield* Effect.fail(
                new FeedError({
                    message: "RSS entry missing required link field",
                })
            );
        }

        if (!entry.title) {
            return yield* Effect.fail(
                new FeedError({
                    message: "RSS entry missing required title field",
                })
            );
        }

        // Generate unique ID from URL
        const id = yield* generateArticleId(entry.link);

        // Parse publication date if available
        let pubDate: Date | undefined;
        if (entry.published) {
            try {
                pubDate = new Date(entry.published);
                // Validate the date
                if (isNaN(pubDate.getTime())) {
                    pubDate = undefined;
                }
            } catch {
                pubDate = undefined;
            }
        }

        // Extract comments URL for Hacker News
        const commentsUrl = source === "hackernews" && "comments" in entry
            ? (entry as any).comments
            : undefined;

        const metadata: RSSMetadata = {
            id,
            title: entry.title,
            url: entry.link,
            description: entry.description,
            pubDate,
            source,
            commentsUrl,
        };

        return metadata;
    }).pipe(
        Effect.withLogSpan("processRSSEntry"),
        Effect.tap((metadata) =>
            Effect.logDebug(`Processed RSS entry: ${metadata.title} (${metadata.id})`)
        )
    );

/**
 * Extract metadata from multiple RSS feed entries
 */
export const extractRSSMetadata = (
    entries: FeedEntry[],
    source: RSSMetadata["source"]
): Effect.Effect<RSSMetadata[], FeedError> =>
    Effect.gen(function* () {
        if (!entries || !Array.isArray(entries) || entries.length === 0) {
            return [];
        }

        // Process all entries, collecting successes and logging failures
        const results = yield* Effect.forEach(
            entries,
            (entry) => processRSSEntry(entry, source).pipe(
                Effect.catchAll((error) =>
                    Effect.as(
                        Effect.logWarning(`Failed to process RSS entry: ${error.message}`),
                        null
                    )
                )
            ),
            { concurrency: "unbounded" } // Metadata extraction is lightweight
        );

        // Filter out failed entries (null values)
        const successfulResults = results.filter((result): result is RSSMetadata => result !== null);

        return successfulResults;
    }).pipe(
        Effect.withLogSpan("extractRSSMetadata"),
        Effect.tap((metadata) =>
            Effect.logInfo(`Extracted metadata for ${metadata.length}/${entries?.length || 0} RSS entries from ${source}`)
        )
    );

/**
 * Default implementation of RSSMetadataService
 */
export const rssMetadataService: RSSMetadataService = {
    extractMetadata: extractRSSMetadata,
    processEntry: processRSSEntry,
    generateId: generateArticleId,
};