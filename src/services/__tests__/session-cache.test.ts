import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Effect } from 'effect';
import {
    createSessionCacheService,
    SessionCacheService,
    CacheError,
    SessionCacheEntry
} from '../session-cache';

describe('SessionCacheService', () => {
    let cacheService: SessionCacheService;

    beforeEach(() => {
        cacheService = createSessionCacheService();
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('Basic Cache Operations', () => {
        it('should store and retrieve cache entries', async () => {
            const articleId = 'test-article-1';
            const content = 'Test article content';
            const summary = 'Test summary';

            // Set cache entry
            const setResult = await Effect.runPromise(
                cacheService.set(articleId, content, summary)
            );
            expect(setResult).toBeUndefined();

            // Get cache entry
            const getResult = await Effect.runPromise(
                cacheService.get(articleId)
            );

            expect(getResult).not.toBeNull();
            expect(getResult!.content).toBe(content);
            expect(getResult!.summary).toBe(summary);
            expect(getResult!.accessCount).toBe(1);
            expect(getResult!.size).toBeGreaterThan(0);
        });

        it('should return null for non-existent entries', async () => {
            const result = await Effect.runPromise(
                cacheService.get('non-existent')
            );
            expect(result).toBeNull();
        });

        it('should handle entries without summary', async () => {
            const articleId = 'test-article-2';
            const content = 'Content without summary';

            await Effect.runPromise(
                cacheService.set(articleId, content)
            );

            const result = await Effect.runPromise(
                cacheService.get(articleId)
            );

            expect(result).not.toBeNull();
            expect(result!.content).toBe(content);
            expect(result!.summary).toBeUndefined();
        });
    });

    describe('TTL (Time To Live) Support', () => {
        it('should expire entries after 1 hour', async () => {
            const articleId = 'expiring-article';
            const content = 'This will expire';

            // Set cache entry
            await Effect.runPromise(
                cacheService.set(articleId, content)
            );

            // Verify entry exists
            let result = await Effect.runPromise(
                cacheService.get(articleId)
            );
            expect(result).not.toBeNull();

            // Fast forward 1 hour + 1 minute
            vi.advanceTimersByTime(61 * 60 * 1000);

            // Entry should be expired and return null
            result = await Effect.runPromise(
                cacheService.get(articleId)
            );
            expect(result).toBeNull();
        });

        it('should not expire entries before TTL', async () => {
            const articleId = 'not-expiring-article';
            const content = 'This should not expire yet';

            await Effect.runPromise(
                cacheService.set(articleId, content)
            );

            // Fast forward 30 minutes (half of TTL)
            vi.advanceTimersByTime(30 * 60 * 1000);

            const result = await Effect.runPromise(
                cacheService.get(articleId)
            );
            expect(result).not.toBeNull();
            expect(result!.content).toBe(content);
        });

        it('should cleanup expired entries', async () => {
            const articleId1 = 'article-1';
            const articleId2 = 'article-2';

            await Effect.runPromise(
                cacheService.set(articleId1, 'Content 1')
            );

            // Fast forward 30 minutes
            vi.advanceTimersByTime(30 * 60 * 1000);

            await Effect.runPromise(
                cacheService.set(articleId2, 'Content 2')
            );

            // Fast forward another 45 minutes (total 75 minutes)
            vi.advanceTimersByTime(45 * 60 * 1000);

            // Cleanup should remove article-1 but not article-2
            const removedCount = await Effect.runPromise(
                cacheService.cleanup()
            );

            expect(removedCount).toBe(1);

            // Verify article-1 is gone and article-2 remains
            const result1 = await Effect.runPromise(cacheService.get(articleId1));
            const result2 = await Effect.runPromise(cacheService.get(articleId2));

            expect(result1).toBeNull();
            expect(result2).not.toBeNull();
        });
    });

    describe('LRU Eviction Policy', () => {
        it('should evict oldest entries when memory limit is exceeded', async () => {
            // Create large content that will exceed 10MB limit
            const largeContent = 'x'.repeat(3 * 1024 * 1024); // 3MB each

            // Add 4 entries (12MB total, should trigger eviction)
            await Effect.runPromise(cacheService.set('article-1', largeContent));
            await Effect.runPromise(cacheService.set('article-2', largeContent));
            await Effect.runPromise(cacheService.set('article-3', largeContent));
            await Effect.runPromise(cacheService.set('article-4', largeContent));

            // First entries should be evicted
            const result1 = await Effect.runPromise(cacheService.get('article-1'));
            const result4 = await Effect.runPromise(cacheService.get('article-4'));

            expect(result1).toBeNull(); // Should be evicted
            expect(result4).not.toBeNull(); // Should remain
        });

        it('should update LRU order on access', async () => {
            const content = 'x'.repeat(2 * 1024 * 1024); // 2MB each

            // Add 3 entries
            await Effect.runPromise(cacheService.set('article-1', content));
            await Effect.runPromise(cacheService.set('article-2', content));
            await Effect.runPromise(cacheService.set('article-3', content));

            // Access article-1 to make it most recently used
            await Effect.runPromise(cacheService.get('article-1'));

            // Add 2 more entries to trigger eviction
            await Effect.runPromise(cacheService.set('article-4', content));
            await Effect.runPromise(cacheService.set('article-5', content));

            // article-1 should remain (recently accessed), article-2 should be evicted
            const result1 = await Effect.runPromise(cacheService.get('article-1'));
            const result2 = await Effect.runPromise(cacheService.get('article-2'));
            const result5 = await Effect.runPromise(cacheService.get('article-5'));

            expect(result1).not.toBeNull(); // Should remain due to recent access
            expect(result2).toBeNull(); // Should be evicted
            expect(result5).not.toBeNull(); // Should remain
        });

        it('should manually evict oldest entry', async () => {
            await Effect.runPromise(cacheService.set('article-1', 'Content 1'));
            await Effect.runPromise(cacheService.set('article-2', 'Content 2'));

            // Manually evict oldest
            await Effect.runPromise(cacheService.evictOldest());

            const result1 = await Effect.runPromise(cacheService.get('article-1'));
            const result2 = await Effect.runPromise(cacheService.get('article-2'));

            expect(result1).toBeNull(); // Should be evicted
            expect(result2).not.toBeNull(); // Should remain
        });
    });

    describe('Cache Statistics', () => {
        it('should track cache hits and misses', async () => {
            await Effect.runPromise(cacheService.set('article-1', 'Content 1'));

            // Generate hits and misses
            await Effect.runPromise(cacheService.get('article-1')); // Hit
            await Effect.runPromise(cacheService.get('article-1')); // Hit
            await Effect.runPromise(cacheService.get('non-existent')); // Miss

            const stats = await Effect.runPromise(cacheService.getStatistics());

            expect(stats.hits).toBe(2);
            expect(stats.misses).toBe(1);
            expect(stats.hitRate).toBe(2 / 3);
            expect(stats.entryCount).toBe(1);
            expect(stats.totalSize).toBeGreaterThan(0);
        });

        it('should track evictions', async () => {
            const largeContent = 'x'.repeat(4 * 1024 * 1024); // 4MB each

            // Add entries that will trigger evictions
            await Effect.runPromise(cacheService.set('article-1', largeContent));
            await Effect.runPromise(cacheService.set('article-2', largeContent));
            await Effect.runPromise(cacheService.set('article-3', largeContent)); // Should trigger eviction

            const stats = await Effect.runPromise(cacheService.getStatistics());

            expect(stats.evictions).toBeGreaterThan(0);
        });

        it('should calculate hit rate correctly', async () => {
            await Effect.runPromise(cacheService.set('article-1', 'Content 1'));

            // 3 hits, 2 misses = 60% hit rate
            await Effect.runPromise(cacheService.get('article-1')); // Hit
            await Effect.runPromise(cacheService.get('article-1')); // Hit
            await Effect.runPromise(cacheService.get('article-1')); // Hit
            await Effect.runPromise(cacheService.get('missing-1')); // Miss
            await Effect.runPromise(cacheService.get('missing-2')); // Miss

            const stats = await Effect.runPromise(cacheService.getStatistics());

            expect(stats.hitRate).toBe(0.6);
        });
    });

    describe('Access Count Tracking', () => {
        it('should increment access count on each get', async () => {
            await Effect.runPromise(cacheService.set('article-1', 'Content 1'));

            // Access multiple times
            let result = await Effect.runPromise(cacheService.get('article-1'));
            expect(result!.accessCount).toBe(1);

            result = await Effect.runPromise(cacheService.get('article-1'));
            expect(result!.accessCount).toBe(2);

            result = await Effect.runPromise(cacheService.get('article-1'));
            expect(result!.accessCount).toBe(3);
        });

        it('should update lastAccessed timestamp', async () => {
            const initialTime = Date.now();
            vi.setSystemTime(initialTime);

            await Effect.runPromise(cacheService.set('article-1', 'Content 1'));

            // Fast forward time
            vi.advanceTimersByTime(5000);

            const result = await Effect.runPromise(cacheService.get('article-1'));

            expect(result!.lastAccessed).toBe(initialTime + 5000);
        });
    });

    describe('Clear Operation', () => {
        it('should clear all cache entries and reset statistics', async () => {
            // Use a fresh cache instance for this test
            const freshCache = createSessionCacheService();

            await Effect.runPromise(freshCache.set('article-1', 'Content 1'));
            await Effect.runPromise(freshCache.set('article-2', 'Content 2'));
            await Effect.runPromise(freshCache.get('article-1')); // Generate some stats

            // Verify we have some stats before clearing
            let stats = await Effect.runPromise(freshCache.getStatistics());
            expect(stats.hits).toBe(1);
            expect(stats.entryCount).toBe(2);

            await Effect.runPromise(freshCache.clear());

            // Verify stats are reset immediately after clear
            stats = await Effect.runPromise(freshCache.getStatistics());
            expect(stats.hits).toBe(0);
            expect(stats.misses).toBe(0);
            expect(stats.evictions).toBe(0);
            expect(stats.entryCount).toBe(0);
            expect(stats.totalSize).toBe(0);

            // Verify cache is empty by checking entries don't exist
            const result1 = await Effect.runPromise(freshCache.get('article-1'));
            const result2 = await Effect.runPromise(freshCache.get('article-2'));

            expect(result1).toBeNull();
            expect(result2).toBeNull();
        });
    });

    describe('Memory Size Calculation', () => {
        it('should calculate entry size correctly', async () => {
            const content = 'Hello World';
            const summary = 'Summary';

            await Effect.runPromise(cacheService.set('article-1', content, summary));

            const result = await Effect.runPromise(cacheService.get('article-1'));

            // Size should include content + summary + overhead
            const expectedMinSize = new TextEncoder().encode(content).length +
                new TextEncoder().encode(summary).length;

            expect(result!.size).toBeGreaterThan(expectedMinSize);
        });

        it('should respect 10MB memory limit', async () => {
            const stats = await Effect.runPromise(cacheService.getStatistics());
            expect(stats.totalSize).toBeLessThanOrEqual(10 * 1024 * 1024);
        });
    });

    describe('Error Handling', () => {
        it('should handle cache operations gracefully', async () => {
            // These operations should not throw
            const result = await Effect.runPromise(cacheService.get('non-existent'));
            expect(result).toBeNull();

            await Effect.runPromise(cacheService.evictOldest()); // Should not throw on empty cache
            await Effect.runPromise(cacheService.clear());
            await Effect.runPromise(cacheService.cleanup());

            const stats = await Effect.runPromise(cacheService.getStatistics());
            expect(stats).toBeDefined();
        });
    });
});