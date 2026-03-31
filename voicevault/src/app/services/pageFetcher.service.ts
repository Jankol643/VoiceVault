/**
 * PageFetcher - Handles web page fetching with proxy support and browser automation.
 * 
 * Responsibilities:
 * - fetchPage(url): Main method to fetch HTML content from a URL with proxy support
 * - createDirectBrowser(): Creates a browser instance without proxy for direct connections
 * - setupBrowserAutomation(page): Configures browser to avoid detection
 * - setupRequestInterception(page): Intercepts and blocks unnecessary resources
 * - waitForContent(page): Waits for page content with multiple selector fallbacks
 * - autoScroll(page): Scrolls page to load dynamic content
 * - handleConsentPage(page): Handles cookie consent popups if present
 * - cleanupResources(page, browser, proxy): Properly closes browser and page resources
 */

import { LoggerService } from '@/app/services/LoggerService';
import ProxyRotationService from '@/app/services/proxy-rotation';
import { ProxyConfig } from '@/app/services/proxy-rotation/types';
import { Browser, HTTPResponse, Page } from 'puppeteer';

interface Config {
    PROXY_RETRY_COUNT: number;
    PAGE_LOAD_TIMEOUT: number;
    SELECTOR_TIMEOUT: number;
    DEBUG_MODE: boolean;
}

interface NavigationResult {
    html: string;
    status: number;
    proxyUsed?: ProxyConfig | null;
}

export class PageFetcher {
    private logger: LoggerService;
    private proxyService: ProxyRotationService;
    private config: Config;
    private correlationId?: string;

    constructor(
        config: Partial<Config>,
        correlationId?: string
    ) {
        this.logger = new LoggerService();
        this.proxyService = new ProxyRotationService();
        this.config = config;
        this.correlationId = correlationId;
    }

    /**
     * Fetches HTML content from a URL with proxy support and browser automation
     * @param url - The URL to fetch
     * @returns HTML content as string
     */
    public async fetchPage(url: string): Promise<string> {
        const requestId = this.generateRequestId();

        this.logger.debug('Starting page fetch', {
            url,
            requestId
        }, {
            correlationId: this.correlationId,
            requestId
        });

        try {
            return await this.proxyService.makeRequest<string>(
                async (proxy: ProxyConfig | null) => {
                    const result = await this.fetchWithBrowser(url, proxy, requestId);
                    return result.html;
                },
                {
                    retryCount: this.config.PROXY_RETRY_COUNT,
                    fallbackToDirect: false,
                    onProxySwitch: (oldProxy: ProxyConfig | null, newProxy: ProxyConfig | null) => {
                        this.logger.warn('Switching proxy', {
                            oldProxy: oldProxy ? `${oldProxy.ip}:${oldProxy.port}` : 'none',
                            newProxy: newProxy ? `${newProxy.ip}:${newProxy.port}` : 'none'
                        }, {
                            correlationId: this.correlationId,
                            requestId
                        });
                    }
                }
            );
        } catch (error) {
            this.logger.error('Failed to fetch page after all retries', error as Error, {
                url,
                requestId
            }, {
                correlationId: this.correlationId,
                requestId
            });
            throw error;
        }
    }

    /**
     * Fetches page content using a browser instance
     * @param url - URL to fetch
     * @param proxy - Proxy configuration (null for direct connection)
     * @param requestId - Unique request identifier for logging
     * @returns Navigation result with HTML content
     */
    private async fetchWithBrowser(
        url: string,
        proxy: ProxyConfig | null,
        requestId: string
    ): Promise<NavigationResult> {
        let browser: Browser | null = null;
        let page: Page | null = null;

        try {
            browser = await this.createBrowser(proxy, requestId);
            page = await browser.newPage();

            await this.setupBrowserAutomation(page, proxy, requestId);
            await this.setupRequestInterception(page, proxy, requestId);

            return await this.navigateAndExtractContent(
                page,
                url,
                proxy,
                requestId
            );
        } catch (error) {
            // Check if this is an empty response error
            if (error instanceof Error &&
                (error.message.includes('ERR_EMPTY_RESPONSE') ||
                    error.message.includes('Empty or insufficient HTML content received'))) {

                this.logger.warn(`Empty response detected from proxy ${proxy?.ip}:${proxy?.port}`, {
                    url,
                    proxy: proxy ? `${proxy.ip}:${proxy.port}` : 'direct'
                }, {
                    correlationId: this.correlationId,
                    requestId
                });

                // Re-throw with a specific error type for the proxy service to handle
                throw new Error(`EMPTY_RESPONSE_FROM_PROXY:${proxy?.ip}:${proxy?.port}`);
            }

            const result = await this.handleFetchError(
                error,
                page,
                url,
                proxy,
                requestId
            );
            return { html: result, status: 0, proxyUsed: proxy };
        } finally {
            await this.cleanupResources(page, browser, proxy, requestId);
        }
    }

    /**
     * Creates a browser instance (with or without proxy)
     * @param proxy - Proxy configuration
     * @param requestId - Request identifier for logging
     * @returns Browser instance
     */
    private async createBrowser(
        proxy: ProxyConfig | null,
        requestId: string
    ): Promise<Browser> {
        if (!proxy) {
            this.logger.debug('Making direct connection (no proxy)', {
                requestId
            }, {
                correlationId: this.correlationId,
                requestId
            });

            return this.createDirectBrowser();
        }

        this.logger.debug('Proxy request callback started', {
            proxy: { ip: proxy.ip, port: proxy.port },
            requestId
        }, {
            correlationId: this.correlationId,
            requestId
        });

        return await this.getBrowser(proxy);
    }

    /**
     * Creates a browser instance without proxy (direct connection)
     * @returns Browser instance
     */
    private async createDirectBrowser(): Promise<Browser> {
        const puppeteer = await import('puppeteer');

        return await puppeteer.launch({
            headless: true,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-accelerated-2d-canvas',
                '--disable-gpu',
                '--window-size=1920,1080',
                '--disable-web-security',
                '--disable-features=IsolateOrigins,site-per-process',
                '--disable-blink-features=AutomationControlled',
                '--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
            ],
            defaultViewport: {
                width: 1920,
                height: 1080
            }
        });
    }

    /**
     * Configures browser page to avoid automation detection
     * @param page - Puppeteer page instance
     * @param proxy - Proxy configuration for logging
     * @param requestId - Request identifier for logging
     */
    private async setupBrowserAutomation(
        page: Page,
        proxy: ProxyConfig | null,
        requestId: string
    ): Promise<void> {
        // Hide WebDriver
        await page.evaluateOnNewDocument(() => {
            // Overwrite the navigator properties
            Object.defineProperty(navigator, 'webdriver', {
                get: () => false,
            });

            // Overwrite the chrome property
            Object.defineProperty(window, 'chrome', {
                get: () => ({
                    runtime: {},
                    loadTimes: () => { },
                    csi: () => { },
                    app: {}
                }),
            });

            // Add more properties
            Object.defineProperty(navigator, 'plugins', {
                get: () => [1, 2, 3, 4, 5],
            });

            Object.defineProperty(navigator, 'languages', {
                get: () => ['en-US', 'en'],
            });

            // Overwrite permissions
            const originalQuery = window.navigator.permissions.query;
            window.navigator.permissions.query = (parameters) => (
                parameters.name === 'notifications' ?
                    Promise.resolve({ state: Notification.permission }) :
                    originalQuery(parameters)
            );
        });

        // Set realistic user agent and headers
        const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
        await page.setUserAgent(userAgent);

        // Set viewport
        await page.setViewport({
            width: 1920,
            height: 1080,
            deviceScaleFactor: 1,
            hasTouch: false,
            isLandscape: true,
            isMobile: false
        });

        // Set extra headers
        const headers = {
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
            'Accept-Language': 'en-US,en;q=0.9',
            'Accept-Encoding': 'gzip, deflate, br',
            'DNT': '1',
            'Connection': 'keep-alive',
            'Upgrade-Insecure-Requests': '1',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'none',
            'Sec-Fetch-User': '?1',
            'Cache-Control': 'max-age=0',
            'Sec-Ch-Ua': '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"',
            'Sec-Ch-Ua-Mobile': '?0',
            'Sec-Ch-Ua-Platform': '"Windows"'
        };

        await page.setExtraHTTPHeaders(headers);

        this.logger.debug('HTTP headers set', { headers }, {
            correlationId: this.correlationId,
            requestId
        });
    }

    /**
     * Sets up request interception to block unnecessary resources
     * @param page - Puppeteer page instance
     * @param proxy - Proxy configuration for logging
     * @param requestId - Request identifier for logging
     */
    private async setupRequestInterception(
        page: Page,
        proxy: ProxyConfig | null,
        requestId: string
    ): Promise<void> {
        await page.setRequestInterception(true);

        let requestCount = 0;
        let blockedCount = 0;

        page.on('request', (req) => {
            requestCount++;
            const resourceType = req.resourceType();
            if (resourceType === 'image' || resourceType === 'stylesheet' ||
                resourceType === 'font' || resourceType === 'media') {
                req.abort();
                blockedCount++;
            } else {
                req.continue();
            }
        });

        this.logger.debug('Request interception enabled', {
            totalRequests: requestCount,
            blockedRequests: blockedCount
        }, {
            correlationId: this.correlationId,
            requestId
        });
    }

    /**
     * Navigates to URL and extracts content from the page
     * @param page - Puppeteer page instance
     * @param url - URL to navigate to
     * @param proxy - Proxy configuration
     * @param requestId - Request identifier for logging
     * @returns Navigation result with HTML content
     */
    private async navigateAndExtractContent(
        page: Page,
        url: string,
        proxy: ProxyConfig | null,
        requestId: string
    ): Promise<{ html: string; status: number; proxyUsed?: ProxyConfig | null }> {
        try {
            this.logger.debug(`Navigating to ${url} via proxy: ${proxy ? `${proxy.ip}:${proxy.port}` : 'direct'}`);

            let response: HTTPResponse | null = null;
            try {
                response = await page.goto(url, {
                    waitUntil: 'networkidle2',
                    timeout: this.config.PAGE_LOAD_TIMEOUT
                });
            } catch (error) {
                // Check for empty response specifically
                if (error instanceof Error && (error.message.includes('ERR_EMPTY_RESPONSE') ||
                    error.message.includes('net::ERR_EMPTY_RESPONSE'))) {

                    this.logger.warn(`Empty response from proxy ${proxy?.ip}:${proxy?.port}`);

                    // Try to get current page content even if response failed
                    try {
                        const html = await page.content();
                        if (html && html.length > 1000) { // Basic validation
                            return { html, status: 200, proxyUsed: proxy };
                        }
                    } catch (contentError) {
                        this.logger.warn('Could not extract page content after empty response');
                    }

                    // Throw a specific error for the proxy service to handle
                    throw new Error(`EMPTY_RESPONSE_FROM_PROXY:${proxy?.ip}:${proxy?.port}`);
                }
                // Re-throw other errors
                throw error;
            }

            if (!response) {
                throw new Error('No response received');
            }

            const status = response.status();

            // Check for empty response body
            const content = await page.content();
            if (!content || content.length < 1000) {
                this.logger.warn(`Received suspiciously small HTML (${content?.length || 0} bytes)`);

                // Try to wait a bit more and retry content extraction
                await new Promise(resolve => setTimeout(resolve, 2000));
                const retryContent = await page.content();

                if (retryContent && retryContent.length > 1000) {
                    return { html: retryContent, status, proxyUsed: proxy };
                }

                // Throw a specific error for the proxy service to handle
                throw new Error(`EMPTY_RESPONSE_FROM_PROXY:${proxy?.ip}:${proxy?.port}`);
            }

            return { html: content, status, proxyUsed: proxy };
        } catch (error) {
            this.logger.error(`Error navigating to ${url}:`, error as Error);
            throw error;
        }
    }

    /**
     * Waits for page content with multiple selector fallbacks
     * @param page - Puppeteer page instance
     * @param proxy - Proxy configuration for logging
     * @param requestId - Request identifier for logging
     */
    private async waitForContent(
        page: Page,
        proxy: ProxyConfig | null,
        requestId: string
    ): Promise<void> {
        const selectors = [
            'ytd-rich-grid-renderer',
            'ytd-item-section-renderer',
            '#contents',
            'ytd-browse',
            'body',
            '#page-manager'
        ];

        this.logger.debug('Waiting for content selectors', {
            selectors,
            timeout: this.config.SELECTOR_TIMEOUT
        }, {
            correlationId: this.correlationId,
            requestId
        });

        try {
            const selectorStart = Date.now();
            await page.waitForSelector(selectors.join(', '), {
                timeout: this.config.SELECTOR_TIMEOUT
            });

            const selectorTime = Date.now() - selectorStart;

            this.logger.debug('Content selectors found', {
                selectorTimeMs: selectorTime
            }, {
                correlationId: this.correlationId,
                requestId
            });
        } catch {
            this.logger.warn('Primary selectors not found, waiting for body instead', null, {
                correlationId: this.correlationId,
                requestId
            });

            // Fallback to waiting for body
            await page.waitForSelector('body', {
                timeout: this.config.SELECTOR_TIMEOUT
            });
        }
    }

    /**
     * Scrolls page to load dynamic content
     * @param page - Puppeteer page instance
     * @param proxy - Proxy configuration for logging
     * @param requestId - Request identifier for logging
     */
    private async autoScroll(
        page: Page,
        proxy: ProxyConfig | null,
        requestId: string
    ): Promise<void> {
        this.logger.debug('Starting auto-scroll', null, {
            correlationId: this.correlationId,
            requestId
        });

        const scrollStart = Date.now();

        await this.performAutoScroll(page);

        const scrollTime = Date.now() - scrollStart;

        this.logger.debug('Auto-scroll completed', {
            scrollTimeMs: scrollTime
        }, {
            correlationId: this.correlationId,
            requestId
        });
    }

    /**
 * Performs auto-scrolling on the page to load dynamic content
 * @param page - Puppeteer page instance
 */
    private async performAutoScroll(page: Page): Promise<void> {
        await page.evaluate(async () => {
            await new Promise<void>((resolve) => {
                let totalHeight = 0;
                const distance = 100;
                const timer = setInterval(() => {
                    const scrollHeight = document.body.scrollHeight;
                    window.scrollBy(0, distance);
                    totalHeight += distance;

                    if (totalHeight >= scrollHeight) {
                        clearInterval(timer);
                        setTimeout(resolve, 500); // Wait for content to load
                    }
                }, 100);
            });
        });
    }

    /**
        * Handles fetch errors and attempts to get fallback HTML
        * @param error - The error that occurred
        * @param page - Puppeteer page instance (may be null)
        * @param url - URL being fetched
        * @param proxy - Proxy configuration
        * @param requestId - Request identifier for logging
        * @returns Fallback HTML or rethrows error
        */
    private async handleFetchError(
        error: unknown,
        page: Page | null,
        url: string,
        proxy: ProxyConfig | null,
        requestId: string
    ): Promise<string> {
        const connectionType = proxy ? `proxy ${proxy.ip}:${proxy.port}` : 'direct connection';

        this.logger.error(`Error fetching page via ${connectionType}`, error as Error, {
            url,
            proxy: proxy ? { host: proxy.ip, port: proxy.port } : null
        }, {
            correlationId: this.correlationId,
            requestId
        });

        // Try to get HTML even if some elements didn't load
        if (page) {
            try {
                const fallbackHtml = await page.content();

                await this.saveErrorHtml(
                    fallbackHtml,
                    url,
                    connectionType,
                    proxy,
                    error,
                    requestId
                );

                this.logger.warn('Using fallback HTML after error', {
                    htmlLength: fallbackHtml.length
                }, {
                    correlationId: this.correlationId,
                    requestId
                });

                return fallbackHtml;
            } catch (e) {
                this.logger.error('Failed to get fallback HTML', e as Error, {
                    url
                }, {
                    correlationId: this.correlationId,
                    requestId
                });
            }
        }

        throw error;
    }

    /**
     * Handles cookie consent popups if present
     * @param page - Puppeteer page instance
     */
    private async handleConsentPage(page: Page): Promise<void> {
        const consentSelectors = [
            '[aria-label*="Accept all"]',
            '[aria-label*="agree"]',
            '[aria-label*="consent"]',
            'button:has-text("Accept all")',
            'button:has-text("I agree")',
            'button:has-text("Agree")',
            'form[action*="consent"] button[type="submit"]',
            '.yt-spec-button-shape-next--size-m', // YouTube's new button design
            '#content button:has-text("Accept")',
            'button[aria-label*="cookie"]'
        ];

        try {
            // Wait a short time for consent dialog to appear
            const selector = consentSelectors.join(', ');
            await page.waitForSelector(selector, {
                timeout: this.config.SELECTOR_TIMEOUT
            }).then(async (element) => {
                if (element) {
                    await element.click();
                    // Wait for dialog to disappear
                    await page.waitForFunction(() => {
                        const dialog = document.querySelector('[aria-label*="Accept all"]') ||
                            document.querySelector('[aria-label*="agree"]') ||
                            document.querySelector('[aria-label*="consent"]');
                        return !dialog || dialog.getAttribute('aria-hidden') === 'true';
                    }, { timeout: 3000 });
                }
            }).catch(() => {
                // No consent dialog found, continue
            });
        } catch (error) {
            // Consent dialog handling failed, continue with page load
        }
    }

    /**
     * Properly closes browser and page resources
     * @param page - Puppeteer page instance
     * @param browser - Puppeteer browser instance
     * @param proxy - Proxy configuration for logging
     * @param requestId - Request identifier for logging
     */
    private async cleanupResources(
        page: Page | null,
        browser: Browser | null,
        proxy: ProxyConfig | null,
        requestId: string
    ): Promise<void> {
        const cleanupStart = Date.now();

        try {
            if (page && !page.isClosed()) {
                await page.close().catch((error) => {
                    this.logger.warn('Error closing page', error, {
                        requestId
                    }, {
                        correlationId: this.correlationId,
                        requestId,
                        proxy: proxy || undefined  // Fixed: convert null to undefined
                    });
                });
            }
        } catch (error) {
            this.logger.warn('Error during page cleanup', error as Error, {
                requestId
            }, {
                correlationId: this.correlationId,
                requestId,
                proxy: proxy || undefined  // Fixed: convert null to undefined
            });
        }

        try {
            if (browser && browser.connected) {
                await browser.close().catch((error) => {
                    this.logger.warn('Error closing browser', error, {
                        requestId
                    }, {
                        correlationId: this.correlationId,
                        requestId,
                        proxy: proxy || undefined  // Fixed: convert null to undefined
                    });
                });
            }
        } catch (error) {
            this.logger.warn('Error during browser cleanup', error as Error, {
                requestId
            }, {
                correlationId: this.correlationId,
                requestId,
                proxy: proxy || undefined  // Fixed: convert null to undefined
            });
        }

        const cleanupTime = Date.now() - cleanupStart;
        this.logger.debug('Cleanup completed', {
            cleanupTimeMs: cleanupTime
        }, {
            correlationId: this.correlationId,
            requestId,
            proxy: proxy || undefined  // Fixed: convert null to undefined
        });
    }

    /**
     * Generates a unique request ID for tracking
     * @returns Unique request identifier
     */
    private generateRequestId(): string {
        return `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    }

    /**
     * Saves error HTML to file for debugging
     * @param html - HTML content to save
     * @param url - URL that was fetched
     * @param connectionType - Type of connection used
     * @param proxy - Proxy configuration
     * @param error - Error that occurred
     * @param requestId - Request identifier for logging
     */
    private async saveErrorHtml(
        html: string,
        url: string,
        connectionType: string,
        proxy: ProxyConfig | null,
        error: unknown,
        requestId: string
    ): Promise<void> {
        try {
            const fs = await import('fs/promises');
            const path = await import('path');

            const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
            const domain = new URL(url).hostname.replace(/[^a-zA-Z0-9]/g, '_');
            const filename = `error-${domain}-${timestamp}-${requestId.substring(0, 8)}.html`;
            const errorDir = path.join(process.cwd(), 'error_html');

            await fs.mkdir(errorDir, { recursive: true });

            const filepath = path.join(errorDir, filename);
            const errorInfo = `<!-- 
URL: ${url}
Connection: ${connectionType}
Proxy: ${proxy ? `${proxy.ip}:${proxy.port}` : 'none'}
Error: ${error instanceof Error ? error.message : String(error)}
Stack: ${error instanceof Error ? error.stack : 'N/A'}
Request ID: ${requestId}
Timestamp: ${new Date().toISOString()}
-->\n\n${html}`;

            await fs.writeFile(filepath, errorInfo, 'utf-8');

            this.logger.debug('Error HTML saved', {
                filename,
                filepath
            }, {
                correlationId: this.correlationId,
                requestId,
                proxy: proxy || undefined  // Fixed: convert null to undefined
            });
        } catch (error) {
            this.logger.warn('Failed to save error HTML', error as Error, {
                requestId
            }, {
                correlationId: this.correlationId,
                requestId,
                proxy: proxy || undefined  // Fixed: convert null to undefined
            });
        }
    }

    /**
     * Gets browser instance with proxy configuration
     * @param proxy - Proxy configuration
     * @returns Browser instance
     */
    private async getBrowser(proxy: ProxyConfig): Promise<Browser> {
        const puppeteer = await import('puppeteer');

        const proxyUrl = proxy.username && proxy.password
            ? `http://${proxy.username}:${proxy.password}@${proxy.ip}:${proxy.port}`
            : `http://${proxy.ip}:${proxy.port}`;

        return await puppeteer.launch({
            headless: true,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-accelerated-2d-canvas',
                '--disable-gpu',
                `--proxy-server=${proxyUrl}`,
                '--window-size=1920,1080',
                '--disable-web-security',
                '--disable-features=IsolateOrigins,site-per-process',
                '--disable-blink-features=AutomationControlled',
                '--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
            ],
            defaultViewport: {
                width: 1920,
                height: 1080
            }
        });
    }
}