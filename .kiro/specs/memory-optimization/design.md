# Design Document

## Overview

This design implements memory optimization strategies for the CloudFlare worker to prevent crashes and improve reliability. The solution focuses on content size management, streaming processing, memory monitoring, and graceful degradation patterns using Effect.ts functional programming principles.

## Architecture

### Memory Management Layer
```
┌─────────────────────────────────────────────────────────────┐
│                    Memory Management Layer                   │
├─────────────────────────────────────────────────────────────┤
│  Memory Monitor  │  Content Limiter  │  Garbage Collector   │
│  - Usage tracking│  - Size validation│  - Cleanup triggers  │
│  - Circuit breaker│  - Truncation    │  - Resource release │
└─────────────────────────────────────────────────────────────┘
                              │
┌─────────────────────────────────────────────────────────────┐
│                   Processing Pipeline                        │
├─────────────────────────────────────────────────────────────┤
│ Stream Reader → Chunk Processor → DOM Cleaner → Compressor  │
└─────────────────────────────────────────────────────────────┘
                              │
┌─────────────────────────────────────────────────────────────┐
│                    Existing Services                         │
├─────────────────────────────────────────────────────────────┤
│   HttpClient   │   KVStorage   │   Article Processor        │
└─────────────────────────────────────────────────────────────┘
```

## Components and Interfaces

### 1. Memory Monitor Service

```typescript
interface MemoryMonitorService {
  readonly getCurrentUsage: () => Effect.Effect<MemoryUsage, never>
  readonly checkMemoryPressure: () => Effect.Effect<MemoryPressureLevel, never>
  readonly withMemoryGuard: <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E | MemoryError, R>
}

type MemoryUsage = {
  used: number
  available: number
  percentage: number
}

type MemoryPressureLevel = 'low' | 'medium' | 'high' | 'critical'
```

### 2. Content Size Manager

```typescript
interface ContentSizeManagerService {
  readonly validateContentSize: (content: string) => Effect.Effect<boolean, never>
  readonly truncateContent: (content: string, maxSize: number) => Effect.Effect<string, never>
  readonly compressContent: (content: string) => Effect.Effect<Uint8Array, CompressionError>
  readonly decompressContent: (data: Uint8Array) => Effect.Effect<string, CompressionError>
}

const CONTENT_LIMITS = {
  RAW_HTML_MAX: 500 * 1024,      // 500KB raw HTML
  PROCESSED_MAX: 1024 * 1024,    // 1MB processed content
  COMPRESSION_THRESHOLD: 50 * 1024, // 50KB compression threshold
  CHUNK_SIZE: 100 * 1024         // 100KB chunk size
}
```

### 3. Streaming Article Processor

```typescript
interface StreamingProcessorService {
  readonly processArticleStream: (
    url: string
  ) => Effect.Effect<ArticleSummary, ArticleError>
  readonly processInChunks: <A>(
    content: string,
    processor: (chunk: string) => Effect.Effect<A, Error>
  ) => Effect.Effect<A[], Error>
}
```

### 4. Enhanced KV Storage with Compression

```typescript
interface CompressedKVStorageService extends KVStorageService {
  readonly putCompressed: (
    key: string,
    value: string | object
  ) => Effect.Effect<void, KVError>
  readonly getDecompressed: <T>(
    key: string
  ) => Effect.Effect<T | null, KVError>
}
```

## Data Models

### Memory Monitoring Models

```typescript
type MemoryError = {
  readonly _tag: 'MemoryError'
  readonly level: MemoryPressureLevel
  readonly message: string
  readonly currentUsage: MemoryUsage
}

type CompressionError = {
  readonly _tag: 'CompressionError'
  readonly operation: 'compress' | 'decompress'
  readonly message: string
}
```

### Enhanced Article Processing Models

```typescript
type ProcessingResult = {
  readonly success: boolean
  readonly data: ArticleSummary | null
  readonly error?: string
  readonly memoryUsage?: MemoryUsage
  readonly compressed: boolean
  readonly truncated: boolean
}

type ProcessingMetrics = {
  readonly articlesProcessed: number
  readonly memoryPeakUsage: number
  readonly compressionRatio: number
  readonly processingTime: number
}
```

## Error Handling

### Memory Pressure Handling

1. **Low Pressure (< 60%)**: Normal operation
2. **Medium Pressure (60-80%)**: Reduce concurrency to 1
3. **High Pressure (80-90%)**: Cache-only mode, no new processing
4. **Critical Pressure (> 90%)**: Return error responses, trigger cleanup

### Circuit Breaker Pattern

```typescript
const memoryCircuitBreaker = Effect.gen(function* () {
  const monitor = yield* MemoryMonitor
  const pressure = yield* monitor.checkMemoryPressure()
  
  if (pressure === 'critical') {
    return yield* Effect.fail(new MemoryError({
      level: pressure,
      message: 'Memory circuit breaker activated'
    }))
  }
  
  return pressure
})
```

### Graceful Degradation Strategy

```mermaid
graph TD
    A[Request] --> B{Memory Check}
    B -->|Low/Medium| C[Full Processing]
    B -->|High| D[Cache Only]
    B -->|Critical| E[Error Response]
    
    C --> F{Content Size Check}
    F -->|< 500KB| G[Normal Processing]
    F -->|> 500KB| H[Truncate & Process]
    
    G --> I[Store Result]
    H --> I
    D --> J[Return Cached]
    E --> K[Return Error]
```

## Testing Strategy

### Memory Testing

1. **Load Testing**: Process large articles to test memory limits
2. **Stress Testing**: Concurrent processing under memory pressure
3. **Memory Leak Testing**: Long-running processes to detect leaks
4. **Circuit Breaker Testing**: Verify proper activation under pressure

### Unit Testing

1. **Content Size Manager**: Test truncation and compression
2. **Memory Monitor**: Test pressure level detection
3. **Streaming Processor**: Test chunked processing
4. **Error Handling**: Test graceful degradation scenarios

### Integration Testing

1. **CloudFlare Worker**: Test in actual CF environment
2. **KV Storage**: Test compressed storage operations
3. **End-to-End**: Test complete article processing pipeline
4. **Performance**: Measure memory usage improvements

## Implementation Strategy

### Phase 1: Memory Monitoring
- Implement MemoryMonitor service
- Add memory pressure detection
- Integrate circuit breaker pattern

### Phase 2: Content Management
- Implement ContentSizeManager service
- Add content truncation and compression
- Update KV storage with compression

### Phase 3: Streaming Processing
- Implement streaming article processor
- Add chunked content processing
- Update DOM processing to use chunks

### Phase 4: Integration & Optimization
- Integrate all services with existing code
- Reduce concurrency limits
- Add comprehensive error handling

### Phase 5: Monitoring & Tuning
- Add detailed logging and metrics
- Fine-tune memory thresholds
- Optimize compression ratios