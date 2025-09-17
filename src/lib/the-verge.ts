import { extract, type FeedEntry } from "@extractus/feed-extractor";
import { Effect } from "effect";
import { FeedError } from "../services/errors";
import { extractRSSMetadata, type RSSMetadata } from "./rss-metadata";

export type FeedEntryWithComments = FeedEntry & { comments: string };

// Effect-based implementation - returns full feed entries (for backward compatibility)
export const getTheVergeFeedEffect = Effect.gen(function* () {
  const data = yield* Effect.tryPromise({
    try: () =>
      extract("https://www.theverge.com/rss/index.xml", {
        getExtraEntryFields(entryData) {
          return {
            comments: (entryData as FeedEntryWithComments).comments,
          };
        },
      }),
    catch: (error) =>
      new FeedError({
        message: `Failed to extract The Verge RSS feed: ${error}`,
      }),
  });

  if (!data.entries) {
    return yield* Effect.fail(
      new FeedError({
        message: "No entries found in The Verge RSS feed",
      })
    );
  }

  return data.entries as FeedEntryWithComments[];
}).pipe(
  Effect.withLogSpan("getFeed"),
  Effect.tapBoth({
    onFailure: (error) =>
      Effect.logError(`Failed to fetch The Verge feed: ${error.message}`),
    onSuccess: (entries) =>
      Effect.logInfo(
        `Successfully fetched ${entries.length} The Verge entries`
      ),
  })
);

// New metadata-only implementation
export const getTheVergeMetadataEffect = Effect.gen(function* () {
  const data = yield* Effect.tryPromise({
    try: () =>
      extract("https://www.theverge.com/rss/index.xml", {
        getExtraEntryFields(entryData) {
          return {
            comments: (entryData as FeedEntryWithComments).comments,
          };
        },
      }),
    catch: (error) =>
      new FeedError({
        message: `Failed to extract The Verge RSS feed: ${error}`,
      }),
  });

  if (!data.entries) {
    return yield* Effect.fail(
      new FeedError({
        message: "No entries found in The Verge RSS feed",
      })
    );
  }

  // Extract only metadata, no article content fetching
  const metadata = yield* extractRSSMetadata(
    data.entries as FeedEntryWithComments[],
    "theverge"
  );

  return metadata;
}).pipe(
  Effect.withLogSpan("getTheVergeMetadata"),
  Effect.tapBoth({
    onFailure: (error) =>
      Effect.logError(`Failed to fetch The Verge metadata: ${error.message}`),
    onSuccess: (metadata) =>
      Effect.logInfo(`Successfully extracted metadata for ${metadata.length} The Verge articles`),
  })
);
