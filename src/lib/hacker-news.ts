import { extract, type FeedEntry } from "@extractus/feed-extractor";
import { Effect } from "effect";
import { FeedError } from "../services/errors";
import { extractRSSMetadata, type RSSMetadata } from "./rss-metadata";

export type FeedEntryWithComments = FeedEntry & { comments: string };

// Original async function (kept for reference/migration)
export async function getFeed() {
	const data = await extract("https://news.ycombinator.com/rss", {
		getExtraEntryFields(entryData) {
			return {
				comments: (entryData as FeedEntryWithComments).comments,
			};
		},
	});
	return data.entries as FeedEntryWithComments[];
}

// New Effect-based implementation - returns full feed entries (for backward compatibility)
export const getFeedEffect = Effect.gen(function* () {
	const data = yield* Effect.tryPromise({
		try: () =>
			extract("https://news.ycombinator.com/rss", {
				getExtraEntryFields(entryData) {
					return {
						comments: (entryData as FeedEntryWithComments).comments,
					};
				},
			}),
		catch: (error) =>
			new FeedError({
				message: `Failed to extract Hacker News RSS feed: ${error}`,
			}),
	});

	if (!data.entries) {
		return yield* Effect.fail(
			new FeedError({
				message: "No entries found in Hacker News RSS feed",
			}),
		);
	}

	return data.entries as FeedEntryWithComments[];
}).pipe(
	Effect.withLogSpan("getFeed"),
	Effect.tapBoth({
		onFailure: (error) =>
			Effect.logError(`Failed to fetch HN feed: ${error.message}`),
		onSuccess: (entries) =>
			Effect.logInfo(`Successfully fetched ${entries.length} HN entries`),
	}),
);

// New metadata-only implementation
export const getHackerNewsMetadataEffect = Effect.gen(function* () {
	const data = yield* Effect.tryPromise({
		try: () =>
			extract("https://news.ycombinator.com/rss", {
				getExtraEntryFields(entryData) {
					return {
						comments: (entryData as FeedEntryWithComments).comments,
					};
				},
			}),
		catch: (error) =>
			new FeedError({
				message: `Failed to extract Hacker News RSS feed: ${error}`,
			}),
	});

	if (!data.entries) {
		return yield* Effect.fail(
			new FeedError({
				message: "No entries found in Hacker News RSS feed",
			}),
		);
	}

	// Extract only metadata, no article content fetching
	const metadata = yield* extractRSSMetadata(
		data.entries as FeedEntryWithComments[],
		"hackernews"
	);

	return metadata;
}).pipe(
	Effect.withLogSpan("getHackerNewsMetadata"),
	Effect.tapBoth({
		onFailure: (error) =>
			Effect.logError(`Failed to fetch HN metadata: ${error.message}`),
		onSuccess: (metadata) =>
			Effect.logInfo(`Successfully extracted metadata for ${metadata.length} HN articles`),
	}),
);
