import type { RSSMetadata } from "../lib/rss-metadata";

interface ArticleItemProps {
    article: RSSMetadata;
    index: number;
}

export function ArticleItem({ article, index }: ArticleItemProps) {
    return (
        <article class="article-item" id={`article-${article.id}`}>
            <header>
                <h3
                    hx-get={`/api/article/${article.id}`}
                    hx-target={`#content-${article.id}`}
                    hx-indicator={`#loading-${article.id}`}
                    hx-swap="innerHTML"
                    hx-on="htmx:beforeRequest: this.closest('.article-item').classList.add('article-loading'); htmx:afterRequest: this.closest('.article-item').classList.remove('article-loading'); htmx:responseError: handleArticleError(event); htmx:timeout: handleArticleTimeout(event)"
                    class={`article-title outline ${index % 2 === 0 ? "primary" : "secondary"}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`Load full article: ${article.title}`}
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
    );
}