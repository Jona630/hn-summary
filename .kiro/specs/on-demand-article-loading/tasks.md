# Implementation Plan

- [x] 1. Create RSS metadata extraction service
  - Modify existing RSS feed services to extract only metadata (title, link, description, date)
  - Add unique ID generation using URL hashing
  - Remove article content fetching from initial RSS processing
  - Create TypeScript interfaces for RSSMetadata model
  - Write unit tests for metadata extraction and ID generation
  - _Requirements: 1.1, 1.2, 1.3_

- [x] 2. Implement on-demand article loading service
  - Create ArticleLoaderService with Effect-based architecture
  - Implement article fetching with timeout handling (5 second limit)
  - Add retry logic with exponential backoff (3 attempts maximum)
  - Create error handling for network failures and parsing errors
  - Write unit tests for successful and failed article loading scenarios
  - _Requirements: 2.1, 2.2, 2.3, 2.4_

- [x] 3. Build session-based caching system
  - Create SessionCacheService using in-memory storage
  - Implement LRU eviction policy with 10MB memory limit
  - Add TTL support for 1-hour cache expiration
  - Create cache hit/miss tracking and statistics
  - Write unit tests for cache operations and eviction policies
  - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [x] 4. Create loading state management system
  - Implement LoadingStateService to track article loading progress
  - Add support for multiple concurrent loading states
  - Create loading progress estimation based on content size
  - Implement loading cancellation functionality
  - Write unit tests for state transitions and concurrent loading
  - _Requirements: 3.1, 3.2, 3.3, 3.4_

- [x] 5. Implement request deduplication service
  - Create RequestDeduplicationService to prevent duplicate article fetches
  - Add request queuing for concurrent access to same article
  - Implement request cancellation and cleanup
  - Create shared promise handling for multiple users requesting same article
  - Write unit tests for deduplication scenarios and concurrent requests
  - _Requirements: 6.1, 6.2, 6.3_

- [x] 6. Update main route handlers for metadata-only loading
  - Modify GET / route to fetch only RSS metadata
  - Update GET /the-verge route to use metadata-only approach
  - Remove article content processing from initial page load
  - Add pagination support for RSS metadata
  - Create fast-loading article list UI with click handlers
  - _Requirements: 1.1, 1.2, 1.4_

- [x] 7. Create on-demand article endpoint
  - Add GET /api/article/:id route for individual article loading
  - Integrate all services (cache, loader, deduplication, loading state)
  - Implement JSON response format for HTMX integration
  - Add proper error responses with retry suggestions
  - Create loading progress streaming for long-running requests
  - _Requirements: 2.1, 2.2, 2.3, 2.4, 3.1_

- [ ] 8. Add frontend loading states and interactions
  - Implement HTMX-based article loading without page refresh
  - Create loading spinner and progress indicators
  - Add error handling UI with retry buttons
  - Implement click-to-load functionality for article headlines
  - Create responsive loading states for mobile devices
  - _Requirements: 3.1, 3.2, 3.3, 2.4_

- [x] 9. Integrate memory monitoring and optimization
  - Add memory usage tracking for cache and loading operations
  - Implement automatic cache eviction when memory limits approached
  - Create memory usage logging and monitoring
  - Add performance metrics collection for load times
  - Optimize garbage collection for large article content
  - _Requirements: 4.1, 4.2, 4.3, 4.4_

- [x] 10. Create comprehensive error handling system
  - Implement graceful degradation for all failure scenarios
  - Add user-friendly error messages with actionable suggestions
  - Create fallback links to original articles when loading fails
  - Implement automatic retry with user notification
  - Add error logging and monitoring for debugging
  - _Requirements: 2.4, 3.4, 6.4_

- [ ] 11. Add performance optimizations
  - Implement content compression for cached articles
  - Add request prioritization for active users vs background requests
  - Create streaming response handling for large articles
  - Optimize concurrent request handling with proper queuing
  - Add response caching headers for static content
  - _Requirements: 6.1, 6.2, 6.4_

- [ ] 12. Write integration tests for complete workflow
  - Create end-to-end tests for RSS metadata to article loading flow
  - Test concurrent user scenarios with shared article requests
  - Verify memory usage reduction compared to current implementation
  - Test error recovery and retry mechanisms
  - Create performance benchmarks for load time improvements
  - _Requirements: 1.1, 2.1, 4.4, 5.1, 6.1_