import { Context, Effect, Layer } from "effect";
import { CompressionError } from "./errors.js";

// Content size limits as defined in the design document
export const CONTENT_LIMITS = {
	RAW_HTML_MAX: 500 * 1024, // 500KB raw HTML
	PROCESSED_MAX: 1024 * 1024, // 1MB processed content
	COMPRESSION_THRESHOLD: 50 * 1024, // 50KB compression threshold
	CHUNK_SIZE: 100 * 1024, // 100KB chunk size
} as const;

// Service interface
export interface ContentSizeManagerService {
	readonly validateContentSize: (
		content: string,
	) => Effect.Effect<boolean, never>;
	readonly truncateContent: (
		content: string,
		maxSize: number,
	) => Effect.Effect<string, never>;
	readonly compressContent: (
		content: string,
	) => Effect.Effect<Uint8Array, CompressionError>;
	readonly decompressContent: (
		data: Uint8Array,
	) => Effect.Effect<string, CompressionError>;
}

// Service tag for dependency injection
export const ContentSizeManager =
	Context.GenericTag<ContentSizeManagerService>("ContentSizeManager");

// Helper function to safely truncate HTML content while preserving structure
const truncateHtmlSafely = (html: string, maxSize: number): string => {
	if (html.length <= maxSize) {
		return html;
	}

	// Find a safe truncation point that doesn't break HTML structure
	let truncateAt = maxSize;

	// Look backwards from maxSize to find a safe place to cut
	// Avoid cutting in the middle of HTML tags
	while (truncateAt > 0) {
		const char = html[truncateAt];
		const prevChar = html[truncateAt - 1];

		// Safe to cut at these positions
		if (char === ">" || char === " " || char === "\n" || char === "\t") {
			break;
		}

		// Don't cut inside HTML tags
		if (char === "<" || prevChar === "<") {
			truncateAt--;
			continue;
		}

		truncateAt--;
	}

	// If we couldn't find a safe spot, just cut at maxSize
	if (truncateAt === 0) {
		truncateAt = maxSize;
	}

	const truncated = html.substring(0, truncateAt);

	// Add a comment to indicate truncation
	return `${truncated}<!-- Content truncated for memory optimization -->`;
};

// Compression utilities using gzip
const compressWithGzip = (
	content: string,
): Effect.Effect<Uint8Array, CompressionError> =>
	Effect.tryPromise({
		try: async () => {
			// Convert string to Uint8Array
			const encoder = new TextEncoder();
			const data = encoder.encode(content);

			// Use CompressionStream for gzip compression
			const compressionStream = new CompressionStream("gzip");
			const writer = compressionStream.writable.getWriter();
			const reader = compressionStream.readable.getReader();

			// Write data and close the stream
			await writer.write(data);
			await writer.close();

			// Read compressed data
			const chunks: Uint8Array[] = [];
			let done = false;

			while (!done) {
				const { value, done: readerDone } = await reader.read();
				done = readerDone;
				if (value) {
					chunks.push(value);
				}
			}

			// Combine chunks into single Uint8Array
			const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
			const result = new Uint8Array(totalLength);
			let offset = 0;

			for (const chunk of chunks) {
				result.set(chunk, offset);
				offset += chunk.length;
			}

			return result;
		},
		catch: (error) =>
			new CompressionError({
				operation: "compress",
				message: `Failed to compress content: ${error instanceof Error ? error.message : String(error)}`,
			}),
	});

const decompressWithGzip = (
	data: Uint8Array,
): Effect.Effect<string, CompressionError> =>
	Effect.tryPromise({
		try: async () => {
			// Use DecompressionStream for gzip decompression
			const decompressionStream = new DecompressionStream("gzip");
			const writer = decompressionStream.writable.getWriter();
			const reader = decompressionStream.readable.getReader();

			// Write compressed data and close the stream
			await writer.write(data);
			await writer.close();

			// Read decompressed data
			const chunks: Uint8Array[] = [];
			let done = false;

			while (!done) {
				const { value, done: readerDone } = await reader.read();
				done = readerDone;
				if (value) {
					chunks.push(value);
				}
			}

			// Combine chunks and decode to string
			const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
			const result = new Uint8Array(totalLength);
			let offset = 0;

			for (const chunk of chunks) {
				result.set(chunk, offset);
				offset += chunk.length;
			}

			const decoder = new TextDecoder();
			return decoder.decode(result);
		},
		catch: (error) =>
			new CompressionError({
				operation: "decompress",
				message: `Failed to decompress content: ${error instanceof Error ? error.message : String(error)}`,
			}),
	});

// Service implementation
const ContentSizeManagerServiceLive: ContentSizeManagerService = {
	validateContentSize: (content: string) =>
		Effect.succeed(content.length <= CONTENT_LIMITS.RAW_HTML_MAX),

	truncateContent: (content: string, maxSize: number) =>
		Effect.succeed(truncateHtmlSafely(content, maxSize)),

	compressContent: compressWithGzip,

	decompressContent: decompressWithGzip,
};

// Layer for dependency injection
export const ContentSizeManagerLive = Layer.succeed(
	ContentSizeManager,
	ContentSizeManagerServiceLive,
);
