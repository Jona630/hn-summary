import { describe, it, expect, vi } from "vitest";
import { CONTENT_LIMITS } from "../content-size-manager";

describe("StreamingProcessor", () => {
    describe("Content chunking utilities", () => {
        const splitIntoChunks = (content: string, chunkSize: number): string[] => {
            const chunks: string[] = [];
            for (let i = 0; i < content.length; i += chunkSize) {
                chunks.push(content.substring(i, i + chunkSize));
            }
            return chunks;
        };

        it("should split content into correct chunks", () => {
            const content = "a".repeat(300000); // 300KB content
            const chunks = splitIntoChunks(content, CONTENT_LIMITS.CHUNK_SIZE);

            expect(chunks).toHaveLength(3); // 300KB / 100KB = 3 chunks
            expect(chunks[0]).toHaveLength(CONTENT_LIMITS.CHUNK_SIZE);
            expect(chunks[1]).toHaveLength(CONTENT_LIMITS.CHUNK_SIZE);
            expect(chunks[2]).toHaveLength(300000 - (2 * CONTENT_LIMITS.CHUNK_SIZE)); // Remaining content
        });

        it("should handle single chunk for small content", () => {
            const content = "small content";
            const chunks = splitIntoChunks(content, CONTENT_LIMITS.CHUNK_SIZE);

            expect(chunks).toHaveLength(1);
            expect(chunks[0]).toBe(content);
        });

        it("should handle empty content", () => {
            const content = "";
            const chunks = splitIntoChunks(content, CONTENT_LIMITS.CHUNK_SIZE);

            expect(chunks).toHaveLength(0);
        });
    });

    describe("HTML content validation", () => {
        const validateContentSize = (content: string): boolean => {
            return content.length <= CONTENT_LIMITS.RAW_HTML_MAX;
        };

        const truncateHtmlSafely = (html: string, maxSize: number): string => {
            if (html.length <= maxSize) {
                return html;
            }

            // Find a safe truncation point that doesn't break HTML structure
            let truncateAt = maxSize;

            // Look backwards from maxSize to find a safe place to cut
            while (truncateAt > 0) {
                const char = html[truncateAt];
                const prevChar = html[truncateAt - 1];

                // Safe to cut at these positions
                if (char === ">" || char === " " || char === "\n" || char === "\t") {
                    break;
                }

                // Don't cut inside HTML tags
                if (char === "<" || prevChar === "<") {
                    truncateAt--;
                    continue;
                }

                truncateAt--;
            }

            // If we couldn't find a safe spot, just cut at maxSize
            if (truncateAt === 0) {
                truncateAt = maxSize;
            }

            const truncated = html.substring(0, truncateAt);
            return `${truncated}<!-- Content truncated for memory optimization -->`;
        };

        it("should validate content size correctly", () => {
            const smallContent = "a".repeat(100000); // 100KB
            const largeContent = "a".repeat(600000); // 600KB

            expect(validateContentSize(smallContent)).toBe(true);
            expect(validateContentSize(largeContent)).toBe(false);
        });

        it("should truncate HTML content safely", () => {
            const largeHtml = `<html><body>${"x".repeat(600000)}</body></html>`;
            const truncated = truncateHtmlSafely(largeHtml, CONTENT_LIMITS.RAW_HTML_MAX);

            expect(truncated.length).toBeLessThanOrEqual(CONTENT_LIMITS.RAW_HTML_MAX + 100); // Allow for comment
            expect(truncated).toContain("<!-- Content truncated for memory optimization -->");
        });

        it("should not truncate content that is already small enough", () => {
            const smallHtml = "<html><body><h1>Small content</h1></body></html>";
            const result = truncateHtmlSafely(smallHtml, CONTENT_LIMITS.RAW_HTML_MAX);

            expect(result).toBe(smallHtml);
        });

        it("should avoid cutting inside HTML tags", () => {
            const html = "<div>content</div><span>more content</span>";
            const truncated = truncateHtmlSafely(html, 20); // Force truncation

            // Should not end with incomplete tag
            expect(truncated).not.toMatch(/<[^>]*$/);
        });
    });

    describe("URL normalization", () => {
        const normalizeUrls = (document: any, baseUrl: string): void => {
            // Fix image URLs
            const images = document.getElementsByTagName("img");
            for (let i = 0; i < images.length; i++) {
                const img = images[i];
                try {
                    img.src = new URL(img.src, baseUrl).href;
                } catch {
                    // Skip invalid URLs
                }
            }

            // Fix link URLs and add security attributes
            const links = document.getElementsByTagName("a");
            for (let i = 0; i < links.length; i++) {
                const link = links[i];
                try {
                    link.href = new URL(link.href, baseUrl).href;
                    link.setAttribute("target", "_blank");
                    link.setAttribute("rel", "noopener nofollow");
                } catch {
                    // Skip invalid URLs
                }
            }
        };

        it("should normalize relative URLs correctly", () => {
            // Mock DOM elements
            const mockImg = {
                src: "relative.jpg",
                setAttribute: () => { },
            };

            const mockLink = {
                href: "relative-link",
                setAttribute: vi.fn(),
            };

            const mockDocument = {
                getElementsByTagName: vi.fn().mockImplementation((tagName: string) => {
                    if (tagName === "img") return [mockImg];
                    if (tagName === "a") return [mockLink];
                    return [];
                }),
            };

            const baseUrl = "https://example.com";
            normalizeUrls(mockDocument, baseUrl);

            expect(mockImg.src).toBe("https://example.com/relative.jpg");
            expect(mockLink.href).toBe("https://example.com/relative-link");
            expect(mockLink.setAttribute).toHaveBeenCalledWith("target", "_blank");
            expect(mockLink.setAttribute).toHaveBeenCalledWith("rel", "noopener nofollow");
        });

        it("should handle invalid URLs gracefully", () => {
            const mockImg = {
                src: "not-a-valid-url",
                setAttribute: () => { },
            };

            const mockDocument = {
                getElementsByTagName: vi.fn().mockReturnValue([mockImg]),
            };

            const baseUrl = "invalid-base-url";

            // Should not throw
            expect(() => normalizeUrls(mockDocument, baseUrl)).not.toThrow();
        });
    });

    describe("Memory pressure simulation", () => {
        type MemoryPressureLevel = "low" | "medium" | "high" | "critical";

        const getMemoryPressureLevel = (percentage: number): MemoryPressureLevel => {
            if (percentage >= 90) return "critical";
            if (percentage >= 80) return "high";
            if (percentage >= 60) return "medium";
            return "low";
        };

        const getMemorySafeConcurrency = (
            maxConcurrency: number,
            pressure: MemoryPressureLevel
        ): number => {
            switch (pressure) {
                case "critical":
                    return 0; // No concurrent operations
                case "high":
                    return 1; // Single operation only
                case "medium":
                    return Math.max(1, Math.floor(maxConcurrency / 2)); // Reduced concurrency
                default:
                    return maxConcurrency; // Normal concurrency
            }
        };

        it("should determine memory pressure levels correctly", () => {
            expect(getMemoryPressureLevel(50)).toBe("low");
            expect(getMemoryPressureLevel(70)).toBe("medium");
            expect(getMemoryPressureLevel(85)).toBe("high");
            expect(getMemoryPressureLevel(95)).toBe("critical");
        });

        it("should adjust concurrency based on memory pressure", () => {
            const maxConcurrency = 4;

            expect(getMemorySafeConcurrency(maxConcurrency, "low")).toBe(4);
            expect(getMemorySafeConcurrency(maxConcurrency, "medium")).toBe(2);
            expect(getMemorySafeConcurrency(maxConcurrency, "high")).toBe(1);
            expect(getMemorySafeConcurrency(maxConcurrency, "critical")).toBe(0);
        });
    });

    describe("HTTP streaming utilities", () => {
        it("should handle streaming response processing", async () => {
            // Mock ReadableStream
            const chunks = [
                new TextEncoder().encode("chunk1"),
                new TextEncoder().encode("chunk2"),
                new TextEncoder().encode("chunk3"),
            ];

            let chunkIndex = 0;
            const mockReader = {
                read: vi.fn().mockImplementation(() => {
                    if (chunkIndex < chunks.length) {
                        return Promise.resolve({
                            done: false,
                            value: chunks[chunkIndex++],
                        });
                    }
                    return Promise.resolve({ done: true, value: undefined });
                }),
                releaseLock: vi.fn(),
            };

            const mockStream = {
                getReader: vi.fn().mockReturnValue(mockReader),
            };

            // Simulate processing chunks
            const processedChunks: string[] = [];
            const reader = mockStream.getReader();

            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (value) {
                        processedChunks.push(new TextDecoder().decode(value));
                    }
                }
            } finally {
                reader.releaseLock();
            }

            expect(processedChunks).toEqual(["chunk1", "chunk2", "chunk3"]);
            expect(mockReader.releaseLock).toHaveBeenCalled();
        });
    });
});