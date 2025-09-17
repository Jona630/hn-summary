import { Effect } from "effect";
import { Hono } from "hono";
import { raw } from "hono/html";
import { jsxRenderer } from "hono/jsx-renderer";
import { getHackerNewsMetadataEffect } from "./lib/hacker-news";
import { getTheVergeMetadataEffect } from "./lib/the-verge";
import type { RSSMetadata } from "./lib/rss-metadata";
import { runEffect } from "./runtime";
import type { CloudflareBindings } from "./services/environment";
import type { AppEnv } from "./types";

const app = new Hono<AppEnv>();

app.use(
  "*",
  jsxRenderer(({ children }) => {
    return (
      <html lang="en">
        <head>
          <link
            rel="icon"
            href="https://jkrdok5j3d.ufs.sh/f/jaHwekd2vgiCSeTG8yxaRfnOYq90p8kxmlH1MJGgK7Nrv5Fa"
          />
          <link
            rel="stylesheet"
            href="https://cdn.jsdelivr.net/npm/@picocss/pico@2/css/pico.purple.min.css"
          />
          <script src="https://unpkg.com/htmx.org@1.9.10"></script>
          <title>Tatu News</title>
          <style>{`
            /* Loading States */
            .loading-spinner {
              display: inline-block;
              width: 20px;
              height: 20px;
              border: 3px solid #f3f3f3;
              border-top: 3px solid #3498db;
              border-radius: 50%;
              animation: spin 1s linear infinite;
            }
            
            .loading-spinner-large {
              width: 40px;
              height: 40px;
              border-width: 4px;
            }
            
            @keyframes spin {
              0% { transform: rotate(0deg); }
              100% { transform: rotate(360deg); }
            }
            
            .loading-container {
              display: flex;
              align-items: center;
              justify-content: center;
              padding: 2rem;
              background: var(--pico-card-background-color);
              border-radius: var(--pico-border-radius);
              margin: 1rem 0;
            }
            
            .loading-text {
              margin-left: 1rem;
              color: var(--pico-muted-color);
            }
            
            .progress-bar {
              width: 100%;
              height: 8px;
              background-color: var(--pico-muted-border-color);
              border-radius: 4px;
              overflow: hidden;
              margin: 0.5rem 0;
            }
            
            .progress-fill {
              height: 100%;
              background-color: var(--pico-primary-background);
              transition: width 0.3s ease;
              border-radius: 4px;
            }
            
            .estimated-time {
              font-size: 0.8rem;
              color: var(--pico-muted-color);
              text-align: center;
              margin-top: 0.5rem;
            }

            /* Article Items */
            .article-item {
              transition: all 0.2s ease;
              border-radius: var(--pico-border-radius);
              margin-bottom: 1rem;
            }
            
            .article-item:hover {
              background-color: var(--pico-card-background-color);
              transform: translateY(-2px);
              box-shadow: 0 4px 8px rgba(0,0,0,0.1);
            }
            
            .article-title {
              cursor: pointer;
              margin: 0;
              transition: color 0.2s ease;
            }
            
            .article-title:hover {
              color: var(--pico-primary);
            }
            
            .article-content {
              min-height: 60px;
              transition: all 0.3s ease;
            }
            
            .article-loading {
              opacity: 0.7;
              pointer-events: none;
            }

            /* Error Handling */
            .error-message {
              color: var(--pico-del-color);
              padding: 1rem;
              border: 1px solid var(--pico-del-color);
              border-radius: var(--pico-border-radius);
              margin: 1rem 0;
              background: var(--pico-card-background-color);
            }
            
            .error-actions {
              margin-top: 1rem;
              display: flex;
              gap: 0.5rem;
              flex-wrap: wrap;
            }
            
            .retry-button {
              background: var(--pico-primary-background);
              color: var(--pico-primary-inverse);
              border: none;
              padding: 0.5rem 1rem;
              border-radius: var(--pico-border-radius);
              cursor: pointer;
              font-size: 0.9rem;
              transition: background-color 0.2s;
            }
            
            .retry-button:hover {
              background: var(--pico-primary-hover-background);
            }
            
            .cancel-button {
              background: var(--pico-secondary-background);
              color: var(--pico-secondary-inverse);
              border: none;
              padding: 0.5rem 1rem;
              border-radius: var(--pico-border-radius);
              cursor: pointer;
              font-size: 0.9rem;
            }

            /* Mobile Responsive */
            @media (max-width: 768px) {
              .container {
                padding: 0.5rem;
              }
              
              .article-item {
                margin-bottom: 0.5rem;
              }
              
              .article-title {
                font-size: 1.1rem;
                line-height: 1.3;
              }
              
              .loading-container {
                padding: 1rem;
              }
              
              .loading-spinner-large {
                width: 30px;
                height: 30px;
                border-width: 3px;
              }
              
              .error-actions {
                flex-direction: column;
              }
              
              .retry-button, .cancel-button {
                width: 100%;
                text-align: center;
              }
              
              nav ul {
                flex-direction: column;
                gap: 0.5rem;
              }
              
              nav ul li {
                text-align: center;
              }
            }
            
            @media (max-width: 480px) {
              .article-title {
                font-size: 1rem;
              }
              
              .loading-text {
                font-size: 0.9rem;
              }
              
              .estimated-time {
                font-size: 0.7rem;
              }
            }

            /* HTMX Indicators */
            .htmx-indicator {
              display: none;
            }
            
            .htmx-request .htmx-indicator {
              display: block;
            }
            
            .htmx-request.htmx-indicator {
              display: block;
            }

            /* Success States */
            .article-loaded {
              border-left: 4px solid var(--pico-ins-color);
              padding-left: 1rem;
            }
            
            .success-message {
              color: var(--pico-ins-color);
              font-size: 0.9rem;
              margin-bottom: 0.5rem;
            }
          `}</style>
        </head>
        <body class="container">
          <nav>
            <ul>
              <li>
                <strong>Tatu News</strong>
              </li>
            </ul>
            <ul>
              <li>
                <a href="/" class="contrast">
                  Hacker News
                </a>
              </li>
              <li>
                <a href="/the-verge" class="contrast">
                  The Verge
                </a>
              </li>
            </ul>
          </nav>
          {children}
        </body>
      </html>
    );
  })
);

// Main route using metadata-only loading
app.get("/", async (c) => {
  try {
    const page = parseInt(c.req.query("page") || "1");
    const itemsPerPage = 10;

    const bindings: CloudflareBindings = {
      summary_rss_articles: c.env.summary_rss_articles,
      AI: c.env.AI,
    };

    // Create the metadata-only Effect program
    const program = Effect.gen(function* () {
      // Step 1: Fetch only RSS metadata (no article content)
      const metadata = yield* getHackerNewsMetadataEffect;

      // Step 2: Calculate pagination
      const startIndex = (page - 1) * itemsPerPage;
      const endIndex = startIndex + itemsPerPage;
      const paginatedMetadata = metadata?.slice(startIndex, endIndex) || [];
      const totalItems = metadata?.length || 0;
      const totalPages = Math.ceil(totalItems / itemsPerPage);

      return {
        metadata: paginatedMetadata,
        totalPages,
        currentPage: page,
        totalItems
      };
    }).pipe(
      Effect.withLogSpan("main-route-metadata"),
      Effect.tapBoth({
        onFailure: (error) => Effect.logError(`Main route failed: ${error}`),
        onSuccess: (data) =>
          Effect.logInfo(
            `Successfully loaded metadata for ${data.metadata.length} articles on page ${data.currentPage}`
          ),
      })
    );

    // Run the Effect program
    const { metadata, totalPages, currentPage, totalItems } = await runEffect(
      program,
      bindings
    );

    // Render fast-loading article list with click handlers
    return c.render(
      <>
        <h1>Hacker News Summary</h1>
        <p>
          Page {currentPage} of {totalPages} ({totalItems} total articles)
        </p>
        <nav style="margin-bottom: 1rem;">
          {currentPage > 1 && (
            <a
              href={`/?page=${currentPage - 1}`}
              class="contrast"
              style="margin-right: 1rem;"
            >
              ← Previous
            </a>
          )}
          {currentPage < totalPages && (
            <a href={`/?page=${currentPage + 1}`} class="contrast">
              Next →
            </a>
          )}
        </nav>
        {metadata.map((article, index) => (
          <article key={article.id} class="article-item">
            <header>
              <h3
                hx-get={`/api/article/${article.id}`}
                hx-target={`#content-${article.id}`}
                hx-indicator={`#loading-${article.id}`}
                style="cursor: pointer; margin: 0;"
                class={`outline ${index % 2 === 0 ? "primary" : "secondary"}`}
                role="button"
              >
                {article.title}
              </h3>
              <div style="margin-top: 0.5rem;">
                <a href={article.url} target="_blank" rel="nofollow noopener" class="contrast">
                  Original Article
                </a>
                {article.commentsUrl && (
                  <>
                    {" | "}
                    <a href={article.commentsUrl} target="_blank" rel="nofollow noopener" class="contrast">
                      Comments
                    </a>
                  </>
                )}
                {article.pubDate && (
                  <small style="margin-left: 1rem; color: var(--pico-muted-color);">
                    {article.pubDate.toLocaleDateString()}
                  </small>
                )}
              </div>
              {article.description && (
                <p style="margin-top: 0.5rem; color: var(--pico-muted-color); font-size: 0.9rem;">
                  {article.description}
                </p>
              )}
            </header>
            <div id={`loading-${article.id}`} class="htmx-indicator">
              <div class="loading-spinner"></div>
              <span style="margin-left: 0.5rem;">Loading article content...</span>
            </div>
            <div id={`content-${article.id}`} class="article-content">
              <p style="color: var(--pico-muted-color); font-style: italic;">
                Click the title above to load the full article content
              </p>
            </div>
          </article>
        ))}
      </>
    );
  } catch (error) {
    console.error("Route error:", error);
    c.status(500);
    return c.render(
      <h1>Error: {error instanceof Error ? error.message : "Unknown error"}</h1>
    );
  }
});

app.get("/the-verge", async (c) => {
  try {
    const page = parseInt(c.req.query("page") || "1");
    const itemsPerPage = 10;

    const bindings: CloudflareBindings = {
      summary_rss_articles: c.env.summary_rss_articles,
      AI: c.env.AI,
    };

    // Create the metadata-only Effect program
    const program = Effect.gen(function* () {
      // Step 1: Fetch only RSS metadata (no article content)
      const metadata = yield* getTheVergeMetadataEffect;

      // Step 2: Calculate pagination
      const startIndex = (page - 1) * itemsPerPage;
      const endIndex = startIndex + itemsPerPage;
      const paginatedMetadata = metadata?.slice(startIndex, endIndex) || [];
      const totalItems = metadata?.length || 0;
      const totalPages = Math.ceil(totalItems / itemsPerPage);

      return {
        metadata: paginatedMetadata,
        totalPages,
        currentPage: page,
        totalItems
      };
    }).pipe(
      Effect.withLogSpan("the-verge-route-metadata"),
      Effect.tapBoth({
        onFailure: (error) => Effect.logError(`The Verge route failed: ${error}`),
        onSuccess: (data) =>
          Effect.logInfo(
            `Successfully loaded metadata for ${data.metadata.length} The Verge articles on page ${data.currentPage}`
          ),
      })
    );

    // Run the Effect program
    const { metadata, totalPages, currentPage, totalItems } = await runEffect(
      program,
      bindings
    );

    // Render fast-loading article list with click handlers
    return c.render(
      <>
        <h1>The Verge Summary</h1>
        <p>
          Page {currentPage} of {totalPages} ({totalItems} total articles)
        </p>
        <nav style="margin-bottom: 1rem;">
          {currentPage > 1 && (
            <a
              href={`/the-verge?page=${currentPage - 1}`}
              class="contrast"
              style="margin-right: 1rem;"
            >
              ← Previous
            </a>
          )}
          {currentPage < totalPages && (
            <a href={`/the-verge?page=${currentPage + 1}`} class="contrast">
              Next →
            </a>
          )}
        </nav>
        {metadata.map((article, index) => (
          <article key={article.id} class="article-item">
            <header>
              <h3
                hx-get={`/api/article/${article.id}`}
                hx-target={`#content-${article.id}`}
                hx-indicator={`#loading-${article.id}`}
                style="cursor: pointer; margin: 0;"
                class={`outline ${index % 2 === 0 ? "primary" : "secondary"}`}
                role="button"
              >
                {article.title}
              </h3>
              <div style="margin-top: 0.5rem;">
                <a href={article.url} target="_blank" rel="nofollow noopener" class="contrast">
                  Original Article
                </a>
                {article.commentsUrl && (
                  <>
                    {" | "}
                    <a href={article.commentsUrl} target="_blank" rel="nofollow noopener" class="contrast">
                      Comments
                    </a>
                  </>
                )}
                {article.pubDate && (
                  <small style="margin-left: 1rem; color: var(--pico-muted-color);">
                    {article.pubDate.toLocaleDateString()}
                  </small>
                )}
              </div>
              {article.description && (
                <p style="margin-top: 0.5rem; color: var(--pico-muted-color); font-size: 0.9rem;">
                  {article.description}
                </p>
              )}
            </header>
            <div id={`loading-${article.id}`} class="htmx-indicator">
              <div class="loading-spinner"></div>
              <span style="margin-left: 0.5rem;">Loading article content...</span>
            </div>
            <div id={`content-${article.id}`} class="article-content">
              <p style="color: var(--pico-muted-color); font-style: italic;">
                Click the title above to load the full article content
              </p>
            </div>
          </article>
        ))}
      </>
    );
  } catch (error) {
    console.error("Route error:", error);
    c.status(500);
    return c.render(
      <h1>Error: {error instanceof Error ? error.message : "Unknown error"}</h1>
    );
  }
});

// On-demand article loading endpoint
app.get("/api/article/:id", async (c) => {
  const articleId = c.req.param("id");

  try {
    const bindings: CloudflareBindings = {
      summary_rss_articles: c.env.summary_rss_articles,
      AI: c.env.AI,
    };

    // Import services
    const { loadingStateService } = await import("./services/loading-state");

    // For now, skip the complex session cache that requires Effect layers
    // This will be implemented properly when the Effect service layers are working
    console.log(`Loading article on-demand: ${articleId}`);

    // Step 2: Find article metadata from RSS feeds
    const program = Effect.gen(function* () {
      let articleMetadata: RSSMetadata | null = null;

      // Try Hacker News first
      const hackerNewsMetadata = yield* getHackerNewsMetadataEffect.pipe(
        Effect.catchAll(() => Effect.succeed([]))
      );
      articleMetadata = hackerNewsMetadata.find(item => item.id === articleId) || null;

      // If not found, try The Verge
      if (!articleMetadata) {
        const theVergeMetadata = yield* getTheVergeMetadataEffect.pipe(
          Effect.catchAll(() => Effect.succeed([]))
        );
        articleMetadata = theVergeMetadata.find(item => item.id === articleId) || null;
      }

      if (!articleMetadata) {
        return yield* Effect.fail(new Error(`Article not found: ${articleId}`));
      }

      return articleMetadata;
    });

    const articleMetadata = await runEffect(program, bindings);

    // Step 3: Set loading state
    await Effect.runPromise(loadingStateService.setLoading(articleId));

    // Step 4: For now, simulate article loading with a simple fetch
    // This will be replaced with the full service integration once the layers are working
    const response = await fetch(articleMetadata.url, {
      cf: {
        cacheTtl: 60 * 60 * 24,
        cacheEverything: true,
      },
    });

    if (!response.ok) {
      throw new Error(`Failed to fetch article: ${response.status} ${response.statusText}`);
    }

    const html = await response.text();

    // Extract article content using Readability
    let content = "";
    try {
      // Import Readability and DOM parsing utilities
      const { Readability } = await import("@mozilla/readability");
      const DOMPurify = (await import("dompurify")).default;
      const { parseHTML } = await import("linkedom");

      // Parse the HTML
      const { document } = parseHTML(html);

      // Fix relative URLs to absolute URLs
      [...document.getElementsByTagName("img")].forEach((img: any) => {
        if (img.src && !img.src.startsWith("http")) {
          img.src = new URL(img.src, articleMetadata.url).href;
        }
      });

      [...document.getElementsByTagName("a")].forEach((link: any) => {
        if (link.href && !link.href.startsWith("http")) {
          link.href = new URL(link.href, articleMetadata.url).href;
        }
        link.setAttribute("target", "_blank");
        link.setAttribute("rel", "noopener nofollow");
      });

      // Use Readability to extract the main content
      const reader = new Readability(document);
      const article = reader.parse();

      if (article?.content) {
        // Clean the HTML content
        const { window } = parseHTML("");
        const purify = DOMPurify(window);
        content = purify.sanitize(article.content);
      } else {
        // Fallback: try to extract content from common article selectors
        const selectors = [
          'article',
          '[role="main"]',
          '.article-content',
          '.post-content',
          '.entry-content',
          '.content',
          'main'
        ];

        let extractedContent = "";
        for (const selector of selectors) {
          const element = document.querySelector(selector);
          if (element && element.textContent && element.textContent.length > 200) {
            extractedContent = element.innerHTML;
            break;
          }
        }

        if (extractedContent) {
          const { window } = parseHTML("");
          const purify = DOMPurify(window);
          content = purify.sanitize(extractedContent);
        } else {
          // Last resort: extract from body but remove nav, header, footer, sidebar elements
          const body = document.body;
          if (body) {
            // Remove unwanted elements
            const unwantedSelectors = ['nav', 'header', 'footer', 'aside', '.sidebar', '.navigation', '.menu'];
            unwantedSelectors.forEach(selector => {
              const elements = body.querySelectorAll(selector);
              elements.forEach((el: any) => el.remove());
            });

            const { window } = parseHTML("");
            const purify = DOMPurify(window);
            content = purify.sanitize(body.innerHTML);
          }
        }
      }
    } catch (error) {
      console.error("Error extracting article content:", error);
      // Fallback to a simple extraction
      content = `<div>
        <h2>${articleMetadata.title}</h2>
        <p><strong>Source:</strong> <a href="${articleMetadata.url}" target="_blank" rel="noopener nofollow">${articleMetadata.url}</a></p>
        <p>Unable to extract article content. Please visit the original article link above.</p>
      </div>`;
    }

    // If no content was extracted, provide a meaningful fallback
    if (!content || content.trim().length < 50) {
      content = `<div>
        <h2>${articleMetadata.title}</h2>
        <p><strong>Source:</strong> <a href="${articleMetadata.url}" target="_blank" rel="noopener nofollow">${articleMetadata.url}</a></p>
        ${articleMetadata.description ? `<p><strong>Description:</strong> ${articleMetadata.description}</p>` : ''}
        <p>Article content could not be extracted. Please visit the original article link above to read the full content.</p>
      </div>`;
    }

    const result = {
      content,
      summary: "Summary unavailable.",
      loadTime: 1000,
      cached: false,
      metadata: articleMetadata,
    };

    // Step 5: Cache the result (skipped for now due to Effect layer complexity)
    console.log(`Article loaded successfully: ${articleId}`);

    // Step 6: Update loading state to complete
    await Effect.runPromise(loadingStateService.setComplete(articleId));

    // Return JSON response for HTMX integration
    if (c.req.header("HX-Request")) {
      // HTMX request - return HTML fragment
      return c.html(
        <div class="article-loaded">
          <div class="success-message">
            ✓ Article loaded successfully {result.cached ? "(from cache)" : ""}
            {result.loadTime > 0 && ` in ${result.loadTime}ms`}
          </div>
          {result.summary && (
            <div style="background: var(--pico-card-background-color); padding: 1rem; border-radius: var(--pico-border-radius); margin: 1rem 0; border-left: 4px solid var(--pico-primary);">
              <h4 style="margin-top: 0;">Summary</h4>
              <p style="margin-bottom: 0;">{result.summary}</p>
            </div>
          )}
          <div style="margin-top: 1rem;">
            <div dangerouslySetInnerHTML={{ __html: result.content }} />
          </div>
          {result.metadata && (
            <footer style="margin-top: 2rem; padding-top: 1rem; border-top: 1px solid var(--pico-muted-border-color); color: var(--pico-muted-color); font-size: 0.9rem;">
              <p>
                Source: <a href={result.metadata.url} target="_blank" rel="nofollow noopener" class="contrast">
                  {result.metadata.source === "hackernews" ? "Hacker News" : "The Verge"}
                </a>
                {result.metadata.commentsUrl && (
                  <>
                    {" | "}
                    <a href={result.metadata.commentsUrl} target="_blank" rel="nofollow noopener" class="contrast">
                      Comments
                    </a>
                  </>
                )}
              </p>
            </footer>
          )}
        </div>
      );
    } else {
      // Regular JSON API request
      return c.json({
        success: true,
        data: {
          articleId,
          content: result.content,
          summary: result.summary,
          loadTime: result.loadTime,
          cached: result.cached,
          metadata: result.metadata,
        },
      });
    }
  } catch (error) {
    console.error("Article loading error:", error);

    // Update loading state to error
    try {
      const { loadingStateService } = await import("./services/loading-state");
      await Effect.runPromise(
        loadingStateService.setError(articleId, error instanceof Error ? error.message : "Unknown error")
      );
    } catch (stateError) {
      console.error("Failed to update loading state:", stateError);
    }

    const errorMessage = error instanceof Error ? error.message : "Unknown error occurred";

    if (c.req.header("HX-Request")) {
      // HTMX request - return error HTML fragment
      return c.html(
        <div class="error-message">
          <h3>Failed to Load Article</h3>
          <p>{errorMessage}</p>
          <div class="error-actions">
            <button
              class="retry-button"
              hx-get={`/api/article/${articleId}`}
              hx-target={`#content-${articleId}`}
              hx-indicator={`#loading-${articleId}`}
            >
              Retry
            </button>
            <button
              class="cancel-button"
              onclick="this.closest('.error-message').style.display='none'"
            >
              Cancel
            </button>
          </div>
          <p style="margin-top: 1rem; font-size: 0.9rem; color: var(--pico-muted-color);">
            You can also try the <a href="#" onclick="window.open(this.getAttribute('data-original-url'), '_blank')" data-original-url="" class="contrast">original article link</a>.
          </p>
        </div>
      );
    } else {
      // JSON API error response
      c.status(500);
      return c.json({
        success: false,
        error: {
          message: errorMessage,
          articleId,
          retryable: true,
        },
      });
    }
  }
});

app.notFound((c) => {
  return c.render(
    <>
      <h1>Not found - {c.req.path}</h1>
      <a href="/" class="contrast">
        back to home
      </a>
    </>
  );
});

app.onError((error, c) => {
  console.error("App error:", error);
  c.status(500);
  return c.render(
    <>
      <h1>Error - {error.message}</h1>
      <a href="/" class="contrast">
        back to home
      </a>
    </>
  );
});

export default app;
