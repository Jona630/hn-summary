import { Context, Effect, Layer } from "effect";
import { HttpError } from "./errors";

// Add timeout utility
const withTimeout = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  timeoutMs: number
): Effect.Effect<A, E | HttpError, R> =>
  effect.pipe(
    Effect.timeout(`${timeoutMs} millis`),
    Effect.mapError((error) => {
      if (
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        error._tag === "TimeoutException"
      ) {
        return new HttpError({
          message: `Request timed out after ${timeoutMs}ms`,
        });
      }
      return error as E;
    })
  ) as Effect.Effect<A, E | HttpError, R>;

// HTTP Client service interface
export interface HttpClientService {
  readonly get: (
    url: string,
    options?: {
      cache?: any;
      cacheTtl?: number;
      cacheEverything?: boolean;
      timeout?: number;
    }
  ) => Effect.Effect<string, HttpError>;

  readonly fetch: (
    url: string,
    init?: RequestInit & {
      cf?: IncomingRequestCfProperties;
      timeout?: number;
    }
  ) => Effect.Effect<Response, HttpError>;

  readonly getStream: (
    url: string,
    options?: {
      cache?: any;
      cacheTtl?: number;
      cacheEverything?: boolean;
      timeout?: number;
    }
  ) => Effect.Effect<ReadableStream<Uint8Array>, HttpError>;

  readonly processStreamInChunks: <A>(
    stream: ReadableStream<Uint8Array>,
    processor: (chunk: Uint8Array) => Effect.Effect<A, Error>
  ) => Effect.Effect<A[], Error>;
}

// Create the service tag
export class HttpClient extends Context.Tag("HttpClient")<
  HttpClient,
  HttpClientService
>() { }

// Implementation using native fetch with Cloudflare features and timeouts
const makeHttpClientService = (): HttpClientService => ({
  get: (url: string, options = {}) =>
    Effect.gen(function* () {
      const timeout = options.timeout || 30000; // Default 30s timeout
      const cfOptions: Partial<IncomingRequestCfProperties> = {};

      if (options.cacheTtl) {
        cfOptions.cacheTtl = options.cacheTtl;
      }

      if (options.cacheEverything) {
        cfOptions.cacheEverything = options.cacheEverything;
      }

      const fetchEffect = Effect.tryPromise({
        try: () =>
          fetch(url, {
            cf: cfOptions,
            cache: options.cache,
            signal: AbortSignal.timeout(timeout),
          }),
        catch: (error) =>
          new HttpError({
            url,
            message: `Failed to fetch '${url}': ${error}`,
          }),
      });

      const response = yield* withTimeout(fetchEffect, timeout);

      if (!response.ok) {
        return yield* Effect.fail(
          new HttpError({
            status: response.status,
            url,
            message: `HTTP ${response.status}: ${response.statusText}`,
          })
        );
      }

      const textEffect = Effect.tryPromise({
        try: () => response.text(),
        catch: (error) =>
          new HttpError({
            url,
            message: `Failed to read response text from '${url}': ${error}`,
          }),
      });

      return yield* withTimeout(textEffect, 10000); // 10s timeout for reading response
    }),

  fetch: (url: string, init = {}) => {
    const timeout = init.timeout || 30000; // Default 30s timeout
    const fetchEffect = Effect.tryPromise({
      try: () =>
        fetch(url, {
          ...init,
          signal: AbortSignal.timeout(timeout),
        }),
      catch: (error) =>
        new HttpError({
          url,
          message: `Failed to fetch '${url}': ${error}`,
        }),
    });

    return withTimeout(fetchEffect, timeout).pipe(
      Effect.flatMap((response) => {
        if (!response.ok) {
          return Effect.fail(
            new HttpError({
              status: response.status,
              url,
              message: `HTTP ${response.status}: ${response.statusText}`,
            })
          );
        }
        return Effect.succeed(response);
      })
    );
  },

  getStream: (url: string, options = {}) =>
    Effect.gen(function* () {
      const timeout = options.timeout || 30000; // Default 30s timeout
      const cfOptions: Partial<IncomingRequestCfProperties> = {};

      if (options.cacheTtl) {
        cfOptions.cacheTtl = options.cacheTtl;
      }

      if (options.cacheEverything) {
        cfOptions.cacheEverything = options.cacheEverything;
      }

      const fetchEffect = Effect.tryPromise({
        try: () =>
          fetch(url, {
            cf: cfOptions,
            cache: options.cache,
            signal: AbortSignal.timeout(timeout),
          }),
        catch: (error) =>
          new HttpError({
            url,
            message: `Failed to fetch stream '${url}': ${error}`,
          }),
      });

      const response = yield* withTimeout(fetchEffect, timeout);

      if (!response.ok) {
        return yield* Effect.fail(
          new HttpError({
            status: response.status,
            url,
            message: `HTTP ${response.status}: ${response.statusText}`,
          })
        );
      }

      if (!response.body) {
        return yield* Effect.fail(
          new HttpError({
            url,
            message: `No response body available for streaming from '${url}'`,
          })
        );
      }

      return response.body;
    }),

  processStreamInChunks: <A>(
    stream: ReadableStream<Uint8Array>,
    processor: (chunk: Uint8Array) => Effect.Effect<A, Error>
  ): Effect.Effect<A[], Error> =>
    Effect.gen(function* () {
      const reader = stream.getReader();
      const results: A[] = [];

      try {
        while (true) {
          const { done, value } = yield* Effect.tryPromise({
            try: () => reader.read(),
            catch: (error) => new Error(`Stream read error: ${error}`),
          });

          if (done) {
            break;
          }

          if (value) {
            const result = yield* processor(value);
            results.push(result);

            // Small delay to allow garbage collection between chunks
            yield* Effect.sleep(1);
          }
        }

        return results;
      } finally {
        // Always release the reader
        yield* Effect.sync(() => reader.releaseLock());
      }
    }),
});

// Layer for providing the HTTP client service
export const HttpClientServiceLive = Layer.succeed(
  HttpClient,
  makeHttpClientService()
);
