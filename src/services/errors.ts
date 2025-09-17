import { Data } from "effect";

// Base error types for each service
export class HttpError extends Data.TaggedError("HttpError")<{
	readonly status?: number;
	readonly url?: string;
	readonly message: string;
}> { }

export class KVError extends Data.TaggedError("KVError")<{
	readonly operation: "get" | "put" | "delete";
	readonly key: string;
	readonly message: string;
}> { }

export class AIError extends Data.TaggedError("AIError")<{
	readonly operation: string;
	readonly message: string;
}> { }

export class EnvironmentError extends Data.TaggedError("EnvironmentError")<{
	readonly binding: string;
	readonly message: string;
}> { }

// Domain-specific error types
export class FeedError extends Data.TaggedError("FeedError")<{
	readonly message: string;
	readonly cause?: HttpError;
}> { }

export class ArticleError extends Data.TaggedError("ArticleError")<{
	readonly url: string;
	readonly step: "fetch" | "parse" | "clean" | "summarize" | "cache";
	readonly message: string;
	readonly cause?: HttpError | KVError | AIError;
}> { }

// Memory-related error types
export class MemoryError extends Data.TaggedError("MemoryError")<{
	readonly level: "low" | "medium" | "high" | "critical";
	readonly message: string;
	readonly currentUsage: {
		readonly used: number;
		readonly available: number;
		readonly percentage: number;
	};
}> { }

// Content management error types
export class CompressionError extends Data.TaggedError("CompressionError")<{
	readonly operation: "compress" | "decompress";
	readonly message: string;
}> { }

// Streaming processing error types
export class StreamingError extends Data.TaggedError("StreamingError")<{
	readonly operation: "read" | "process" | "chunk";
	readonly message: string;
	readonly url?: string;
}> { }

// Request deduplication error types
export class DeduplicationError extends Data.TaggedError("DeduplicationError")<{
	readonly operation: "get" | "create" | "cancel" | "cleanup";
	readonly articleId: string;
	readonly message: string;
	readonly cause?: Error;
}> { }
