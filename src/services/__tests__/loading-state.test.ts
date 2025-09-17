import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Effect } from 'effect';
import {
    LoadingStateService,
    LoadingState,
    LoadingProgress,
    loadingStateService
} from '../loading-state';

describe('LoadingStateService', () => {
    let service: LoadingStateService;

    beforeEach(() => {
        // Use a fresh instance for each test to avoid state pollution
        service = loadingStateService;
        // Clear any existing states
        Effect.runSync(service.getAllStates()).forEach(state => {
            Effect.runSync(service.cleanup(state.articleId));
        });
    });

    describe('setLoading', () => {
        it('should set loading state for an article', async () => {
            const articleId = 'test-article-1';

            await Effect.runPromise(service.setLoading(articleId));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state).toBeDefined();
            expect(state!.articleId).toBe(articleId);
            expect(state!.status).toBe('loading');
            expect(state!.progress).toBe(0);
            expect(state!.startTime).toBeDefined();
        });

        it('should set loading state with content size estimation', async () => {
            const articleId = 'test-article-2';
            const contentSize = 100 * 1024; // 100KB

            await Effect.runPromise(service.setLoading(articleId, contentSize));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state!.contentSize).toBe(contentSize);
            expect(state!.estimatedTime).toBeGreaterThan(0);
        });

        it('should handle multiple concurrent loading states', async () => {
            const articleIds = ['article-1', 'article-2', 'article-3'];

            // Set multiple articles to loading state
            await Promise.all(
                articleIds.map(id => Effect.runPromise(service.setLoading(id)))
            );

            const allStates = await Effect.runPromise(service.getAllStates());
            expect(allStates).toHaveLength(3);

            articleIds.forEach(id => {
                const state = allStates.find(s => s.articleId === id);
                expect(state).toBeDefined();
                expect(state!.status).toBe('loading');
            });
        });
    });

    describe('setProgress', () => {
        it('should update progress with percentage', async () => {
            const articleId = 'test-article-progress';

            await Effect.runPromise(service.setLoading(articleId));

            const progress: LoadingProgress = {
                bytesLoaded: 50 * 1024,
                totalBytes: 100 * 1024
            };

            await Effect.runPromise(service.setProgress(articleId, progress));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state!.progress).toBe(50);
        });

        it('should update progress with direct percentage', async () => {
            const articleId = 'test-article-direct-progress';

            await Effect.runPromise(service.setLoading(articleId));

            const progress: LoadingProgress = {
                bytesLoaded: 0,
                percentage: 75
            };

            await Effect.runPromise(service.setProgress(articleId, progress));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state!.progress).toBe(75);
        });

        it('should calculate remaining time based on progress', async () => {
            const articleId = 'test-article-time';
            const contentSize = 100 * 1024;

            await Effect.runPromise(service.setLoading(articleId, contentSize));

            // Wait a bit to simulate time passing
            await new Promise(resolve => setTimeout(resolve, 10));

            const progress: LoadingProgress = {
                bytesLoaded: 25 * 1024,
                totalBytes: 100 * 1024
            };

            await Effect.runPromise(service.setProgress(articleId, progress));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state!.estimatedTime).toBeDefined();
            expect(state!.estimatedTime).toBeGreaterThan(0);
        });

        it('should ignore progress updates for non-loading articles', async () => {
            const articleId = 'test-article-complete';

            await Effect.runPromise(service.setLoading(articleId));
            await Effect.runPromise(service.setComplete(articleId));

            const progress: LoadingProgress = {
                bytesLoaded: 50 * 1024,
                totalBytes: 100 * 1024
            };

            await Effect.runPromise(service.setProgress(articleId, progress));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state!.status).toBe('complete');
            expect(state!.progress).toBe(100);
        });
    });

    describe('setComplete', () => {
        it('should set article to complete state', async () => {
            const articleId = 'test-article-complete';

            await Effect.runPromise(service.setLoading(articleId));
            await Effect.runPromise(service.setComplete(articleId));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state!.status).toBe('complete');
            expect(state!.progress).toBe(100);
            expect(state!.estimatedTime).toBe(0);
        });

        it('should handle completion of non-existent article gracefully', async () => {
            const articleId = 'non-existent-article';

            // Should not throw
            await Effect.runPromise(service.setComplete(articleId));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state).toBeNull();
        });
    });

    describe('setError', () => {
        it('should set article to error state', async () => {
            const articleId = 'test-article-error';
            const errorMessage = 'Network timeout';

            await Effect.runPromise(service.setLoading(articleId));
            await Effect.runPromise(service.setError(articleId, errorMessage));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state!.status).toBe('error');
            expect(state!.error).toBe(errorMessage);
            expect(state!.estimatedTime).toBeUndefined();
        });
    });

    describe('cancelLoading', () => {
        it('should cancel loading and set cancelled state', async () => {
            const articleId = 'test-article-cancel';

            await Effect.runPromise(service.setLoading(articleId));
            await Effect.runPromise(service.cancelLoading(articleId));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state!.status).toBe('cancelled');
            expect(state!.estimatedTime).toBeUndefined();
        });

        it('should handle cancellation of non-existent article gracefully', async () => {
            const articleId = 'non-existent-article';

            // Should not throw
            await Effect.runPromise(service.cancelLoading(articleId));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state).toBeNull();
        });
    });

    describe('state transitions', () => {
        it('should handle complete loading workflow', async () => {
            const articleId = 'workflow-test';
            const contentSize = 200 * 1024;

            // Start loading
            await Effect.runPromise(service.setLoading(articleId, contentSize));
            let state = await Effect.runPromise(service.getState(articleId));
            expect(state!.status).toBe('loading');
            expect(state!.progress).toBe(0);

            // Update progress
            await Effect.runPromise(service.setProgress(articleId, {
                bytesLoaded: 100 * 1024,
                totalBytes: 200 * 1024
            }));
            state = await Effect.runPromise(service.getState(articleId));
            expect(state!.progress).toBe(50);

            // Complete loading
            await Effect.runPromise(service.setComplete(articleId));
            state = await Effect.runPromise(service.getState(articleId));
            expect(state!.status).toBe('complete');
            expect(state!.progress).toBe(100);
        });

        it('should handle error during loading', async () => {
            const articleId = 'error-workflow-test';

            await Effect.runPromise(service.setLoading(articleId));
            await Effect.runPromise(service.setProgress(articleId, {
                bytesLoaded: 25 * 1024,
                totalBytes: 100 * 1024
            }));

            const errorMessage = 'Connection failed';
            await Effect.runPromise(service.setError(articleId, errorMessage));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state!.status).toBe('error');
            expect(state!.error).toBe(errorMessage);
        });

        it('should handle cancellation during loading', async () => {
            const articleId = 'cancel-workflow-test';

            await Effect.runPromise(service.setLoading(articleId));
            await Effect.runPromise(service.setProgress(articleId, {
                bytesLoaded: 30 * 1024,
                totalBytes: 100 * 1024
            }));

            await Effect.runPromise(service.cancelLoading(articleId));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state!.status).toBe('cancelled');
        });
    });

    describe('concurrent loading management', () => {
        it('should handle multiple concurrent loading operations', async () => {
            const articleIds = Array.from({ length: 10 }, (_, i) => `concurrent-${i}`);

            // Start all loading operations
            await Promise.all(
                articleIds.map(id => Effect.runPromise(service.setLoading(id, 50 * 1024)))
            );

            // Update progress for all
            await Promise.all(
                articleIds.map(id => Effect.runPromise(service.setProgress(id, {
                    bytesLoaded: 25 * 1024,
                    totalBytes: 50 * 1024
                })))
            );

            // Complete some, error some, cancel some
            await Promise.all([
                ...articleIds.slice(0, 3).map(id => Effect.runPromise(service.setComplete(id))),
                ...articleIds.slice(3, 6).map(id => Effect.runPromise(service.setError(id, 'Test error'))),
                ...articleIds.slice(6, 9).map(id => Effect.runPromise(service.cancelLoading(id)))
            ]);

            const allStates = await Effect.runPromise(service.getAllStates());
            expect(allStates).toHaveLength(10);

            const completeStates = allStates.filter(s => s.status === 'complete');
            const errorStates = allStates.filter(s => s.status === 'error');
            const cancelledStates = allStates.filter(s => s.status === 'cancelled');
            const loadingStates = allStates.filter(s => s.status === 'loading');

            expect(completeStates).toHaveLength(3);
            expect(errorStates).toHaveLength(3);
            expect(cancelledStates).toHaveLength(3);
            expect(loadingStates).toHaveLength(1);
        });

        it('should maintain state isolation between concurrent operations', async () => {
            const article1 = 'isolation-test-1';
            const article2 = 'isolation-test-2';

            await Effect.runPromise(service.setLoading(article1, 100 * 1024));
            await Effect.runPromise(service.setLoading(article2, 200 * 1024));

            // Update progress differently for each
            await Effect.runPromise(service.setProgress(article1, {
                bytesLoaded: 50 * 1024,
                totalBytes: 100 * 1024
            }));

            await Effect.runPromise(service.setProgress(article2, {
                bytesLoaded: 100 * 1024,
                totalBytes: 200 * 1024
            }));

            const state1 = await Effect.runPromise(service.getState(article1));
            const state2 = await Effect.runPromise(service.getState(article2));

            expect(state1!.progress).toBe(50);
            expect(state2!.progress).toBe(50);
            expect(state1!.contentSize).toBe(100 * 1024);
            expect(state2!.contentSize).toBe(200 * 1024);
        });
    });

    describe('cleanup', () => {
        it('should clean up article state and cancellation tokens', async () => {
            const articleId = 'cleanup-test';

            await Effect.runPromise(service.setLoading(articleId));

            let state = await Effect.runPromise(service.getState(articleId));
            expect(state).toBeDefined();

            await Effect.runPromise(service.cleanup(articleId));

            state = await Effect.runPromise(service.getState(articleId));
            expect(state).toBeNull();
        });

        it('should handle cleanup of non-existent article gracefully', async () => {
            const articleId = 'non-existent-cleanup';

            // Should not throw
            await Effect.runPromise(service.cleanup(articleId));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state).toBeNull();
        });
    });

    describe('time estimation', () => {
        it('should provide reasonable time estimates', async () => {
            const articleId = 'time-estimation-test';
            const contentSize = 100 * 1024; // 100KB

            await Effect.runPromise(service.setLoading(articleId, contentSize));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state!.estimatedTime).toBeGreaterThan(0);
            expect(state!.estimatedTime).toBeLessThan(10000); // Should be less than 10 seconds
        });

        it('should update time estimates based on actual progress', async () => {
            const articleId = 'dynamic-time-test';
            const contentSize = 100 * 1024;

            await Effect.runPromise(service.setLoading(articleId, contentSize));

            // Wait a bit and then update progress
            await new Promise(resolve => setTimeout(resolve, 50));

            await Effect.runPromise(service.setProgress(articleId, {
                bytesLoaded: 50 * 1024,
                totalBytes: 100 * 1024
            }));

            const state = await Effect.runPromise(service.getState(articleId));
            expect(state!.estimatedTime).toBeDefined();
            expect(state!.estimatedTime).toBeGreaterThan(0);
        });
    });
});