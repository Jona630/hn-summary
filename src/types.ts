export type AppEnv = {
  Bindings: Cloudflare.Env;
};

export type ArticleSummary = {
  article: string | null | undefined;
  summary: string | null | undefined;
};

// Feed entry from Hacker News
export type FeedEntry = {
  title: string;
  link: string;
  comments: string;
};

// RSS Metadata (re-exported from rss-metadata.ts for convenience)
export type { RSSMetadata } from "./lib/rss-metadata";

// Result types for article processing
export type ArticleProcessingSuccess = {
  success: true;
  data: ArticleSummary;
};

export type ArticleProcessingError = {
  success: false;
  error: string;
  data: null;
};

export type ArticleProcessingResult =
  | ArticleProcessingSuccess
  | ArticleProcessingError;

// Combined result for rendering
export type ArticleWithEntry = {
  entry: FeedEntry;
  result: ArticleProcessingResult;
};

// Combined result for rendering with metadata
export type ArticleWithMetadata = {
  metadata: RSSMetadata;
  result: ArticleProcessingResult;
};

// Loading state types (re-exported from loading-state.ts for convenience)
export type {
  LoadingState,
  LoadingProgress,
  LoadingStateService
} from "./services/loading-state";
