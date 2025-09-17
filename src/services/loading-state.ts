import { Effect } from 'effect';

export interface LoadingState {
    articleId: string;
    status: 'pending' | 'loading' | 'complete' | 'error' | 'cancelled';
    progress?: number;
    estimatedTime?: number;
    error?: string;
    startTime?: number;
    contentSize?: number;
}

export interface LoadingProgress {
    bytesLoaded: number;
    totalBytes?: number;
    percentage?: number;
}

export class LoadingStateError extends Error {
    constructor(
        public operation: string,
        public articleId: string,
        cause?: Error
    ) {
        super(`Loading state ${operation} failed for ${articleId}: ${cause?.message}`);
        this.name = 'LoadingStateError';
    }
}

export interface LoadingStateService {
    setLoading(articleId: string, contentSize?: number): Effect.Effect<void, never>;
    setProgress(articleId: string, progress: LoadingProgress): Effect.Effect<void, never>;
    setComplete(articleId: string): Effect.Effect<void, never>;
    setError(articleId: string, error: string): Effect.Effect<void, never>;
    setCancelled(articleId: string): Effect.Effect<void, never>;
    getState(articleId: string): Effect.Effect<LoadingState | null, never>;
    getAllStates(): Effect.Effect<LoadingState[], never>;
    cancelLoading(articleId: string): Effect.Effect<void, never>;
    cleanup(articleId: string): Effect.Effect<void, never>;
}

class LoadingStateServiceImpl implements LoadingStateService {
    private states = new Map<string, LoadingState>();
    private cancellationTokens = new Map<string, AbortController>();

    setLoading(articleId: string, contentSize?: number): Effect.Effect<void, never> {
        return Effect.sync(() => {
            const controller = new AbortController();
            this.cancellationTokens.set(articleId, controller);

            this.states.set(articleId, {
                articleId,
                status: 'loading',
                progress: 0,
                startTime: Date.now(),
                contentSize,
                estimatedTime: contentSize ? this.estimateLoadTime(contentSize) : undefined
            });
        });
    }

    setProgress(articleId: string, progress: LoadingProgress): Effect.Effect<void, never> {
        return Effect.sync(() => {
            const currentState = this.states.get(articleId);
            if (!currentState || currentState.status !== 'loading') {
                return;
            }

            const percentage = progress.totalBytes
                ? Math.round((progress.bytesLoaded / progress.totalBytes) * 100)
                : progress.percentage;

            const updatedState: LoadingState = {
                ...currentState,
                progress: percentage,
                estimatedTime: this.calculateRemainingTime(currentState, progress)
            };

            this.states.set(articleId, updatedState);
        });
    }

    setComplete(articleId: string): Effect.Effect<void, never> {
        return Effect.sync(() => {
            const currentState = this.states.get(articleId);
            if (!currentState) {
                return;
            }

            this.states.set(articleId, {
                ...currentState,
                status: 'complete',
                progress: 100,
                estimatedTime: 0
            });

            // Clean up cancellation token
            this.cancellationTokens.delete(articleId);
        });
    }

    setError(articleId: string, error: string): Effect.Effect<void, never> {
        return Effect.sync(() => {
            const currentState = this.states.get(articleId);
            if (!currentState) {
                return;
            }

            this.states.set(articleId, {
                ...currentState,
                status: 'error',
                error,
                estimatedTime: undefined
            });

            // Clean up cancellation token
            this.cancellationTokens.delete(articleId);
        });
    }

    setCancelled(articleId: string): Effect.Effect<void, never> {
        return Effect.sync(() => {
            const currentState = this.states.get(articleId);
            if (!currentState) {
                return;
            }

            this.states.set(articleId, {
                ...currentState,
                status: 'cancelled',
                estimatedTime: undefined
            });

            // Clean up cancellation token
            this.cancellationTokens.delete(articleId);
        });
    }

    getState(articleId: string): Effect.Effect<LoadingState | null, never> {
        return Effect.sync(() => {
            return this.states.get(articleId) || null;
        });
    }

    getAllStates(): Effect.Effect<LoadingState[], never> {
        return Effect.sync(() => {
            return Array.from(this.states.values());
        });
    }

    cancelLoading(articleId: string): Effect.Effect<void, never> {
        return Effect.sync(() => {
            const controller = this.cancellationTokens.get(articleId);
            if (controller) {
                controller.abort();
                // Update state directly since we're already in a sync context
                const currentState = this.states.get(articleId);
                if (currentState) {
                    this.states.set(articleId, {
                        ...currentState,
                        status: 'cancelled',
                        estimatedTime: undefined
                    });
                }
                // Clean up cancellation token
                this.cancellationTokens.delete(articleId);
            }
        });
    }

    cleanup(articleId: string): Effect.Effect<void, never> {
        return Effect.sync(() => {
            this.states.delete(articleId);
            const controller = this.cancellationTokens.get(articleId);
            if (controller) {
                controller.abort();
                this.cancellationTokens.delete(articleId);
            }
        });
    }

    private estimateLoadTime(contentSize: number): number {
        // Estimate based on average loading speed (bytes per second)
        // Assume 50KB/s average speed for article content
        const averageSpeed = 50 * 1024; // 50KB/s
        return Math.ceil(contentSize / averageSpeed) * 1000; // Convert to milliseconds
    }

    private calculateRemainingTime(
        currentState: LoadingState,
        progress: LoadingProgress
    ): number | undefined {
        if (!currentState.startTime || !progress.totalBytes || !progress.bytesLoaded) {
            return currentState.estimatedTime;
        }

        const elapsed = Date.now() - currentState.startTime;
        const bytesRemaining = progress.totalBytes - progress.bytesLoaded;

        if (progress.bytesLoaded === 0) {
            return currentState.estimatedTime;
        }

        const averageSpeed = progress.bytesLoaded / elapsed; // bytes per ms
        return Math.ceil(bytesRemaining / averageSpeed);
    }

    // Get cancellation token for external use
    getCancellationToken(articleId: string): AbortSignal | null {
        const controller = this.cancellationTokens.get(articleId);
        return controller ? controller.signal : null;
    }
}

// Singleton instance
export const loadingStateService: LoadingStateService = new LoadingStateServiceImpl();