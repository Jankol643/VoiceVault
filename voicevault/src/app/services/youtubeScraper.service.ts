// src/app/services/youtubeScraper.service.ts
import 'server-only';
import { Browser } from "puppeteer";
import { ProxyRotationService } from "./proxy-rotation";
import { logger } from '@/app/services/LoggerService';
import path from 'path';
import { PageFetcher } from '@/app/services/pageFetcher.service';

// Global configuration
const CONFIG = {
    // Delay configuration
    INITIAL_DELAY_MS: 2000,
    BETWEEN_PAGES_DELAY_MS: 3000,
    BETWEEN_PAGES_JITTER_MS: 2000,
    REQUEST_DELAY_MS: 100,

    // Scraping limits
    MAX_PAGES: 20,
    MAX_CONCURRENT_REQUESTS: 10,
    MAX_REQUESTS_PER_MINUTE: 60,

    // Timeouts
    PAGE_LOAD_TIMEOUT: 120000,
    SELECTOR_TIMEOUT: 50000, // Reduced from 30000 to 10000
    PROXY_RETRY_COUNT: 5,
    DEBUG_MODE: true,

    // Proxy configuration
    PROXY_HEALTH_CHECK_TIMEOUT: 10000,

    // Debugging
    SAVE_HTML_FOR_DEBUGGING: true,
    DEBUG_HTML_DIR: path.join(process.cwd(), 'debug_html')
};

// Generate a correlation ID for tracking the entire scraping session
function generateCorrelationId(): string {
    return `scrape_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

export class YoutubeScraperService {
    private browser: Browser | null = null;
    private proxyService: ProxyRotationService | null = null;
    private correlationId: string = generateCorrelationId();
    public pageFetcher: PageFetcher;

    /**
     * Initialize ProxyRotationService
     */
    constructor() {
        logger.debug('Initializing ProxyRotationService', null, {
            correlationId: this.correlationId,
            service: 'YoutubeScraperService'
        });

        if (!this.proxyService) {
            logger.debug('Creating new ProxyRotationService instance', {
                maxRequestsPerMinute: CONFIG.MAX_REQUESTS_PER_MINUTE,
                maxConcurrentRequests: CONFIG.MAX_CONCURRENT_REQUESTS,
                delayBetweenRequestsMs: CONFIG.REQUEST_DELAY_MS,
                healthCheckTimeoutMs: CONFIG.PROXY_HEALTH_CHECK_TIMEOUT
            }, { correlationId: this.correlationId });

            this.proxyService = new ProxyRotationService({
                maxRequestsPerMinute: CONFIG.MAX_REQUESTS_PER_MINUTE,
                maxConcurrentRequests: CONFIG.MAX_CONCURRENT_REQUESTS,
                delayBetweenRequestsMs: CONFIG.REQUEST_DELAY_MS,
                healthCheckTimeoutMs: CONFIG.PROXY_HEALTH_CHECK_TIMEOUT
            });
        }

        this.pageFetcher = new PageFetcher(
            {
                PROXY_RETRY_COUNT: CONFIG.PROXY_RETRY_COUNT,
                PAGE_LOAD_TIMEOUT: CONFIG.PAGE_LOAD_TIMEOUT,
                SELECTOR_TIMEOUT: CONFIG.SELECTOR_TIMEOUT,
                DEBUG_MODE: true
            },
            this.correlationId
        );
        logger.debug('ProxyRotationService initialized', null, {
            correlationId: this.correlationId
        });
    }

    private extractVideoUrlsFromHtml(html: string): string[] {
        const videoUrls: Set<string> = new Set();

        // Method 1: Look for videoId in the JSON structure (most reliable)
        // This handles cases like: "videoId":"cp75WxUgxpU" and "videoId":"I91Ye2aIbhY"
        const videoIdRegex = /"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"/g;
        let match;
        while ((match = videoIdRegex.exec(html)) !== null) {
            const videoId = match[1];
            videoUrls.add(`https://www.youtube.com/watch?v=${videoId}`);
        }

        // Method 2: Look for serializedShareEntity (base64 encoded IDs)
        // This handles: "serializedShareEntity":"CgtjcDc1V3hVZ3hwVQ%3D%3D"
        const serializedShareRegex = /"serializedShareEntity"\s*:\s*"([^"]*)"/g;
        while ((match = serializedShareRegex.exec(html)) !== null) {
            try {
                const decoded = decodeURIComponent(match[1]);
                // Base64 decode and extract 11-character ID
                const decodedStr = atob(decoded);
                // The ID is typically the last part of the decoded string
                const idMatch = decodedStr.match(/[A-Za-z0-9_-]{11}$/);
                if (idMatch) {
                    videoUrls.add(`https://www.youtube.com/watch?v=${idMatch[0]}`);
                }
            } catch (e) {
                // Skip if decoding fails
            }
        }

        // Method 3: Look for params that might contain video IDs
        // This handles: "params":"-gYNCgtjcDc1V3hVZ3hwVQ%3D%3D"
        const paramsRegex = /"params"\s*:\s*"([^"]*)"/g;
        while ((match = paramsRegex.exec(html)) !== null) {
            try {
                const decoded = decodeURIComponent(match[1]);
                // Try to extract an 11-character ID from the decoded params
                const idMatch = decoded.match(/[A-Za-z0-9_-]{11}/);
                if (idMatch) {
                    videoUrls.add(`https://www.youtube.com/watch?v=${idMatch[0]}`);
                }
            } catch (e) {
                // Skip if decoding fails
            }
        }

        // Method 4: Look for video IDs in thumbnail URLs
        // This handles: https://i.ytimg.com/vi/I91Ye2aIbhY/hqdefault.jpg
        const thumbnailRegex = /i\.ytimg\.com\/vi\/([A-Za-z0-9_-]{11})/g;
        while ((match = thumbnailRegex.exec(html)) !== null) {
            const videoId = match[1];
            videoUrls.add(`https://www.youtube.com/watch?v=${videoId}`);
        }

        // Method 5: Look for any standalone 11-character YouTube ID pattern
        // More restrictive than your original to avoid false positives
        const standaloneIdRegex = /(?:"|'|\/|v=)([A-Za-z0-9_-]{11})(?:"|'|\/|&|$)/g;
        while ((match = standaloneIdRegex.exec(html)) !== null) {
            const videoId = match[1];
            // Additional validation: check if it's likely a YouTube ID
            // YouTube IDs are base64url encoded (A-Z, a-z, 0-9, _, -)
            if (/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
                videoUrls.add(`https://www.youtube.com/watch?v=${videoId}`);
            }
        }

        return Array.from(videoUrls);
    }

    /**
     * Improved continuation token extraction
     */
    private extractContinuationToken(html: string): string | null {
        try {
            // Look for continuation token in various formats
            const patterns = [
                /"continuation":"([^"]+)"/,
                /"continuationCommand".*?"token":"([^"]+)"/,
                /continuation=([^&"]+)/,
                /"token":"([^"]+)"[^}]*}"continuationCommand"/,
                /data-continuation="([^"]+)"/
            ];

            for (const pattern of patterns) {
                const match = html.match(pattern);
                if (match && match[1]) {
                    const token = match[1].replace(/\\u0026/g, '&');
                    return `&continuation=${encodeURIComponent(token)}`;
                }
            }

            return null;
        } catch (error) {
            logger.error('Error extracting continuation token:', error);
            return null;
        }
    }

    /**
     * Enhanced scrapeChannelVideos with better error handling
     */
    private async scrapeChannelVideos(
        channelUrl: string,
        continuationToken: string | null = null
    ): Promise<{
        videoUrls: string[];
        continuationToken: string | null;
        success: boolean;
        error?: string;
    }> {
        try {
            let url = channelUrl;
            if (continuationToken) {
                // Check if channelUrl already has query parameters
                const separator = channelUrl.includes('?') ? '&' : '?';
                url = `${channelUrl}${separator}view=0&sort=dd&shelf_id=0${continuationToken}`;
            } else {
                // Add videos tab to URL if not already present
                if (!url.includes('/videos')) {
                    url = `${url}/videos`;
                }
                url = `${url}?view=0&sort=dd&shelf_id=0`;
            }

            logger.debug(`Scraping videos from: ${url}`, null, {
                correlationId: this.correlationId
            });

            let html: string;
            try {
                html = await this.pageFetcher.fetchPage(url);
            } catch (error) {
                // Check if it's a proxy error that should trigger retry
                if (error instanceof Error && error.message.includes('EMPTY_RESPONSE_FROM_PROXY')) {
                    logger.warn(`Proxy returned empty response, marking as failed and retrying`, {
                        url,
                        error: error.message
                    }, {
                        correlationId: this.correlationId
                    });

                    return {
                        videoUrls: [],
                        continuationToken: null,
                        success: false,
                        error: 'PROXY_EMPTY_RESPONSE'
                    };
                }

                // Re-throw other errors
                throw error;
            }

            // Parse the HTML to extract video URLs and continuation token
            const videoUrls = this.extractVideoUrlsFromHtml(html);
            const nextContinuationToken = this.extractContinuationToken(html);

            logger.debug(`Found ${videoUrls.length} videos on this page`, null, {
                correlationId: this.correlationId
            });

            return {
                videoUrls,
                continuationToken: nextContinuationToken,
                success: true
            };
        } catch (error) {
            logger.error('Error scraping channel videos:', error, {
                url: channelUrl,
                continuationToken
            }, {
                correlationId: this.correlationId
            });

            return {
                videoUrls: [],
                continuationToken: null,
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error'
            };
        }
    }

    /**
     * Delay function using global configuration
     */
    private delay(ms: number): Promise<void> {
        // Add random jitter to avoid pattern detection
        const jitter = Math.random() * 1000;
        return new Promise(resolve => setTimeout(resolve, ms + jitter));
    }

    /**
     * Enhanced getAllVideoUrls with proxy error handling
     */
    public async getAllVideoUrls(channelUrl: string): Promise<string[]> {
        try {
            logger.debug(`Starting to scrape videos from: ${channelUrl}`, null, {
                correlationId: this.correlationId
            });

            // Get videos from the channel
            const videoUrls: Set<string> = new Set();
            let continuationToken: string | null = null;
            let hasMoreVideos = true;
            let safetyCounter = 0;
            let consecutiveFailures = 0;
            const MAX_CONSECUTIVE_FAILURES = 3;

            // Initial delay before starting
            await this.delay(CONFIG.INITIAL_DELAY_MS);

            while (hasMoreVideos && safetyCounter < CONFIG.MAX_PAGES) {
                logger.debug(`Fetching page ${safetyCounter + 1}...`, null, {
                    correlationId: this.correlationId
                });

                const result = await this.scrapeChannelVideos(channelUrl, continuationToken);

                if (result.success) {
                    // Reset consecutive failures counter on success
                    consecutiveFailures = 0;

                    // Add new video URLs
                    result.videoUrls.forEach(url => videoUrls.add(url));

                    if (result.continuationToken && result.videoUrls.length > 0) {
                        continuationToken = result.continuationToken;
                        logger.debug("Found continuation token for next page", null, {
                            correlationId: this.correlationId
                        });
                    } else {
                        hasMoreVideos = false;
                        logger.debug("No more videos found or no continuation token", null, {
                            correlationId: this.correlationId
                        });
                    }
                } else {
                    // Handle failure
                    consecutiveFailures++;
                    logger.warn(`Failed to scrape page ${safetyCounter + 1} (attempt ${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES})`, {
                        error: result.error
                    }, {
                        correlationId: this.correlationId
                    });

                    // If too many consecutive failures, stop
                    if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
                        logger.error(`Too many consecutive failures (${consecutiveFailures}), stopping`, null, {
                            correlationId: this.correlationId
                        });
                        break;
                    }

                    // If it's a proxy error, wait a bit longer before retry
                    if (result.error === 'PROXY_EMPTY_RESPONSE') {
                        logger.debug("Waiting longer due to proxy error...", null, {
                            correlationId: this.correlationId
                        });
                        await this.delay(5000); // Wait 5 seconds for proxy rotation
                    }
                }

                safetyCounter++;

                // Add delay between pages to avoid rate limiting
                if (hasMoreVideos) {
                    logger.debug("Waiting before next page...", null, {
                        correlationId: this.correlationId
                    });
                    await this.delay(
                        CONFIG.BETWEEN_PAGES_DELAY_MS +
                        Math.random() * CONFIG.BETWEEN_PAGES_JITTER_MS
                    );
                }
            }

            logger.debug(`Total unique videos found: ${videoUrls.size}`, null, {
                correlationId: this.correlationId
            });

            return Array.from(videoUrls);
        } catch (error) {
            logger.error('Error getting video URLs:', error, {
                channelUrl
            }, {
                correlationId: this.correlationId
            });
            throw error;
        }
    }

    /**
     * Get total video count from a channel
     */
    public async getChannelVideoCount(channelUrl: string): Promise<number> {
        try {
            logger.debug(`Getting video count from: ${channelUrl}`);

            // Ensure URL points to videos tab
            const url = channelUrl.includes('/videos') ? channelUrl : `${channelUrl}/videos`;

            const html = await this.pageFetcher.fetchPage(url);

            const countPatterns = [
                // Pattern 1: Meta tags
                /"videoCountText"[^}]*"simpleText":"([\d,]+)\s*videos?"/,
                /"videoCountText"[^}]*"accessibility"[^}]*"accessibilityData"[^}]*"label":"([\d,]+)\s*videos?"/,
                /"videosCountText"[^}]*"text":"([\d,]+)\s*videos?"/,
                // Pattern 2: Header
                /"header"[^}]*"videosCountText"[^}]*"text":"([\d,]+)/,
                // Pattern 3: Stats
                /"videosCountText"[^}]*"runs"[^}]*"text":"([\d,]+)/,
                // Pattern 4: Direct text search
                /([\d,]+)\s*videos?\s*<\/span>/i,
                /([\d,]+)\s*videos?\s*<\/div>/i,
                // Pattern 5: Structured data
                /"videoCount"\s*:\s*"([\d,]+)/,
                /"videos"\s*{\s*"total"\s*:\s*([\d,]+)/,
                // Pattern 6: Count video IDs as fallback
                /"videoId":"[A-Za-z0-9_-]{11}"/g
            ];

            let videoCount = 0;

            for (const pattern of countPatterns) {
                const matchResult = html.match(pattern);
                if (matchResult) {
                    if (pattern.source.includes('"videoId"')) {
                        // Count unique video IDs
                        videoCount = this.countUniqueVideoIds(html);
                        break;
                    } else {
                        // Extract number from match
                        const countText = this.extractCountText(matchResult);
                        if (countText) {
                            videoCount = parseInt(countText.replace(/,/g, ''), 10);
                            break;
                        }
                    }
                }
            }

            logger.debug(`Found ${videoCount} videos for channel`);
            return videoCount;
        } catch (error) {
            logger.error('Error getting channel video count:', error);
            throw error;
        }
    }

    /**
     * Helper to extract count text from match
     */
    private extractCountText(match: RegExpMatchArray): string | null {
        if (match[1]) return match[1];
        const firstMatch = match[0];
        const countMatch = firstMatch.match(/([\d,]+)/);
        return countMatch ? countMatch[1] : null;
    }

    /**
     * Helper to count unique video IDs in HTML
     */
    private countUniqueVideoIds(html: string): number {
        const matches = html.match(/"videoId":"[A-Za-z0-9_-]{11}"/g);
        if (!matches) return 0;
        const uniqueIds = new Set(
            matches.map(m => {
                const idMatch = m.match(/"videoId":"([A-Za-z0-9_-]{11})"/);
                return idMatch ? idMatch[1] : null;
            }).filter(Boolean)
        );
        return uniqueIds.size;
    }

    /**
     * Scrape all video URLs from channel with progress callback
     */
    public async getAllVideoUrlsWithProgress(
        channelUrl: string,
        onProgress?: (current: number, total: number) => void
    ): Promise<string[]> {
        try {
            logger.debug(`Starting to scrape videos from: ${channelUrl}`);

            // First get total count for progress tracking
            const totalCount = await this.getChannelVideoCount(channelUrl);
            onProgress?.(0, totalCount);

            // Get videos from the channel
            const videoUrls: Set<string> = new Set();
            let continuationToken: string | null = null;
            let hasMoreVideos = true;
            let safetyCounter = 0;
            const maxPages = Math.ceil(totalCount / 30) + 2; // ~30 videos per page

            let processedCount = 0;

            // Initial delay before starting
            await this.delay(2000);

            while (hasMoreVideos && safetyCounter < maxPages) {
                logger.debug(`Fetching page ${safetyCounter + 1}...`);

                const result = await this.scrapeChannelVideos(channelUrl, continuationToken);

                // Add new video URLs
                const newVideos = result.videoUrls.filter(url => !videoUrls.has(url));
                newVideos.forEach(url => videoUrls.add(url));
                processedCount += newVideos.length;

                // Update progress
                onProgress?.(processedCount, totalCount);

                if (result.continuationToken && result.videoUrls.length > 0) {
                    continuationToken = result.continuationToken;
                    logger.debug("Found continuation token for next page");
                } else {
                    hasMoreVideos = false;
                    logger.debug("No more videos found or no continuation token");
                }

                safetyCounter++;

                // Add delay between pages to avoid rate limiting
                if (hasMoreVideos) {
                    logger.debug("Waiting before next page...");
                    await this.delay(3000 + Math.random() * 2000); // 3-5 second delay
                }
            }

            logger.debug(`Total unique videos found: ${videoUrls.size}`);

            return Array.from(videoUrls);
        } catch (error) {
            logger.error('Error getting video URLs:', error);
            throw error;
        }
    }
}