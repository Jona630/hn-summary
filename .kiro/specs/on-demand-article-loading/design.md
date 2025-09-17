# Design Document

## Overview

The on-demand article loading system transforms the current architecture from a pre-fetch model to a lazy-loading model. Instead of fetching and processing all articles upfront, the system will:

1. **Initial Load**: Fetch only RSS feed metadata (titles, links, descriptions, dates)
2. **On-Demand Loading**: Fetch individual article content when users click on headlines
3. **Progressive Enhancement**: Show loading states and cache recently accessed articles
4. **Memory Optimization**: Reduce memory usage by 70%+ through selective content loading

This design leverages Cloudflare Workers' edge computing capabilities to provide fast RSS metadata delivery while maintaining responsive article loading.

## Architecture

### High-Level Flow

```mermaid
sequenceDiagram
    participant User
    participant Worker
    participant RSS
    participant ArticleSource
    participant KVCache

    User->>Worker: GET /
    Worker->>RSS: Fetch RSS metadata only
    RSS-->>Worker: Headlines, links, dates
    Worker-->>User: Render article list (fast)
    
    User->>Worker: Click article headline
    Worker->>KVCache: Check cache
    alt Cache hit
        KVCache-->>Worker: Cached content
        Worker-->>User: Display article (fast)
    else Cache miss
        Worker-->>User: Show loading state
        Worker->>ArticleSource: Fetch full article
        ArticleSource-->>Worker: Article content
        Worker->>KVCache: Cache article (optional)
        Worker-->>User: Display article
    end
```

### Component Architecture

```mermaid
graph TB
    A[RSS Feed Fetcher] --> B[Metadata Processor]
    B --> C[Article List Renderer]
    
    D[Article Request Handler] --> E[Cache Manager]
    E --> F{Cache Hit?}
    F -->|Yes| G[Serve from Cache]
    F -->|No| H[Article Fetcher]
    H --> I[Content Processor]
    I --> J[Optional Caching]
    J --> K[Article Renderer]
    
    L[Loading State Manager] --> M[UI Components]
    N[Error Handler] --> M
```

## Components and Interfaces

### 1. RSS Metadata Service

**Purpose**: Fetch and process RSS feeds to extract only essential metadata

```typescript
interface RSSMetadata {
  title: string;
  link: string;
  description?: string;
  pubDate?: string;
  source: string;
  id: string; // Generated hash of link
}

interface RSSMetadataService {
  fetchFeedMetadata(feedUrl: string): Effect<RSSMetadata[], FeedError>;
  processFeedEntry(entry: FeedEntry): RSSMetadata;
}
```

**Key Changes from Current Implementation**:
- Remove article content fetching from initial load
- Focus on metadata extraction only
- Add unique ID generation for articles

### 2. On-Demand Article Loader

**Purpose**: Handle individual article fetching when requested by users

```typescript
interface ArticleLoadRequest {
  articleId: string;
  url: string;
  source: string;
}

interface ArticleLoadResponse {
  content: string;
  summary?: string;
  loadTime: number;
  cached: boolean;
}

interface OnDemandArticleService {
  loadArticle(request: ArticleLoadRequest): Effect<ArticleLoadResponse, ArticleError>;
  getLoadingStatus(articleId: string): Effect<LoadingStatus, never>;
  cancelLoad(articleId: string): Effect<void, never>;
}
```

### 3. Session Cache Manager

**Purpose**: Manage temporary caching of loaded articles for improved UX

```typescript
interface SessionCacheEntry {
  content: string;
  summary?: string;
  timestamp: number;
  accessCount: number;
}

interface SessionCacheService {
  get(articleId: string): Effect<SessionCacheEntry | null, never>;
  set(articleId: string, entry: SessionCacheEntry): Effect<void, CacheError>;
  evictOldest(): Effect<void, never>;
  clear(): Effect<void, never>;
}
```

### 4. Loading State Manager

**Purpose**: Track and communicate loading states to the UI

```typescript
interface LoadingState {
  articleId: string;
  status: 'pending' | 'loading' | 'complete' | 'error';
  progress?: number;
  estimatedTime?: number;
  error?: string;
}

interface LoadingStateService {
  setLoading(articleId: string): Effect<void, never>;
  setProgress(articleId: string, progress: number): Effect<void, never>;
  setComplete(articleId: string): Effect<void, never>;
  setError(articleId: string, error: string): Effect<void, never>;
  getState(articleId: string): Effect<LoadingState, never>;
}
```

### 5. Request Deduplication Service

**Purpose**: Prevent duplicate requests for the same article

```typescript
interface RequestDeduplicationService {
  getOrCreateRequest(articleId: string, fetcher: () => Effect<ArticleLoadResponse, ArticleError>): Effect<ArticleLoadResponse, ArticleError>;
  isRequestInProgress(articleId: string): Effect<boolean, never>;
  cancelRequest(articleId: string): Effect<void, never>;
}
```

## Data Models

### RSS Metadata Model

```typescript
interface RSSMetadata {
  id: string; // SHA-256 hash of URL
  title: string;
  url: string;
  description?: string;
  pubDate?: Date;
  source: 'hackernews' | 'theverge';
  commentsUrl?: string;
}
```

### Article Content Model

```typescript
interface ArticleContent {
  id: string;
  url: string;
  title: string;
  content: string;
  summary?: string;
  fetchedAt: Date;
  source: string;
}
```

### Cache Entry Model

```typescript
interface CacheEntry {
  articleId: string;
  content: ArticleContent;
  expiresAt: Date;
  accessCount: number;
  lastAccessed: Date;
}
```

## Error Handling

### Error Types

```typescript
class ArticleLoadError extends Error {
  constructor(
    public articleId: string,
    public url: string,
    public cause?: Error
  ) {
    super(`Failed to load article ${articleId}: ${cause?.message}`);
  }
}

class CacheError extends Error {
  constructor(
    public operation: 'get' | 'set' | 'evict',
    public articleId: string,
    public cause?: Error
  ) {
    super(`Cache ${operation} failed for ${articleId}: ${cause?.message}`);
  }
}
```

### Error Recovery Strategies

1. **Network Failures**: Retry with exponential backoff (3 attempts)
2. **Cache Failures**: Graceful degradation, fetch from source
3. **Content Parsing Failures**: Show error message with link to original
4. **Timeout Handling**: Cancel requests after 10 seconds

## Testing Strategy

### Unit Tests

1. **RSS Metadata Extraction**
   - Test metadata parsing from various RSS formats
   - Verify ID generation consistency
   - Handle malformed RSS feeds

2. **Article Loading**
   - Test successful article fetching
   - Test error scenarios (404, timeout, parsing errors)
   - Test request deduplication

3. **Cache Management**
   - Test cache hit/miss scenarios
   - Test eviction policies
   - Test cache size limits

4. **Loading State Management**
   - Test state transitions
   - Test concurrent loading states
   - Test error state handling

### Integration Tests

1. **End-to-End Article Loading**
   - Test complete flow from RSS to article display
   - Test caching behavior
   - Test error recovery

2. **Performance Tests**
   - Measure initial load time improvement
   - Test memory usage reduction
   - Test concurrent request handling

3. **User Experience Tests**
   - Test loading state visibility
   - Test responsive behavior
   - Test error message clarity

### Load Tests

1. **Concurrent Article Requests**
   - Test 50+ simultaneous article loads
   - Verify request deduplication
   - Test cache performance under load

2. **Memory Usage Tests**
   - Verify 70%+ memory reduction
   - Test cache eviction under memory pressure
   - Test garbage collection behavior

## Implementation Notes

### Route Structure Changes

```typescript
// Current: Pre-fetch everything
app.get('/', async (c) => {
  // Fetch RSS + all articles + summaries
  // High memory usage, slow initial load
});

// New: Metadata only
app.get('/', async (c) => {
  // Fetch RSS metadata only
  // Fast initial load, low memory
});

// New: On-demand article endpoint
app.get('/article/:id', async (c) => {
  // Load specific article on demand
  // Return JSON for HTMX/fetch requests
});
```

### Frontend Enhancement Strategy

1. **Progressive Enhancement**: Start with server-rendered links, enhance with JavaScript
2. **HTMX Integration**: Use HTMX for seamless article loading without full page refresh
3. **Loading States**: Show spinners and progress indicators
4. **Error Handling**: Graceful fallbacks to original article links

### Caching Strategy

1. **No Persistent Storage**: Use only session-based caching to avoid KV costs
2. **Memory Limits**: Implement LRU eviction when cache exceeds 10MB
3. **TTL**: Cache articles for 1 hour maximum
4. **Selective Caching**: Only cache successfully loaded articles

### Performance Optimizations

1. **Request Deduplication**: Multiple users requesting same article share single fetch
2. **Streaming Responses**: Stream article content as it's processed
3. **Compression**: Compress cached content to reduce memory usage
4. **Lazy Loading**: Only load visible articles in viewport