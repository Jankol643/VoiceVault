// src/app/services/proxy-rotation/index.ts

export * from './types';

export { ProxyHealthChecker } from './ProxyHealthChecker';
export { ProxyPoolManager } from './ProxyPoolManager';
export { RateLimiter } from './RateLimiter';

import { LoggerService } from '@/app/services/LoggerService';
import { ProxyHealthChecker } from './ProxyHealthChecker';
import { ProxyPoolManager } from './ProxyPoolManager';
import { RateLimiter } from './RateLimiter';
import { ProxyConfig } from './types';

/**
 * Main ProxyRotationService that combines all proxy management functionality
 */
//TODO: Make proxy rotation work
export class ProxyRotationService {
    private healthChecker: ProxyHealthChecker;
    private poolManager: ProxyPoolManager;
    private rateLimiter: RateLimiter;
    private logger: LoggerService;

    constructor(options: {
        // Health checker options
        healthCheckUrl?: string;
        healthCheckTimeoutMs?: number;
        maxConcurrentChecks?: number;

        // Rate limiter options
        maxRequestsPerMinute?: number;
        maxRequestsPerHour?: number;
        maxConcurrentRequests?: number;
        delayBetweenRequestsMs?: number;
    } = {}) {
        // Initialize health checker
        this.healthChecker = new ProxyHealthChecker({
            healthCheckUrl: options.healthCheckUrl,
            timeoutMs: options.healthCheckTimeoutMs,
            maxConcurrentChecks: options.maxConcurrentChecks,
        });

        // Initialize pool manager
        this.poolManager = new ProxyPoolManager();

        // Initialize rate limiter
        this.rateLimiter = new RateLimiter({
            maxRequestsPerMinute: options.maxRequestsPerMinute || 60,
            maxRequestsPerHour: options.maxRequestsPerHour || 1000,
            maxConcurrentRequests: options.maxConcurrentRequests || 10,
            delayBetweenRequestsMs: options.delayBetweenRequestsMs || 100,
        });

        this.logger = new LoggerService();
    }

    /**
     * Health check all proxies
     */
    async healthCheckAllProxies(
        onProgress?: (checked: number, total: number) => void
    ): Promise<Map<string, { success: boolean; latencyMs?: number; error?: string }>> {
        const proxies = this.poolManager.getAllProxies();
        const results = await this.healthChecker.checkProxies(proxies, onProgress);

        // Update metrics in pool manager
        for (const [proxyId, result] of results.entries()) {
            this.poolManager.updateProxyMetrics(proxyId, result.success, result.latencyMs);
        }

        return results;
    }

    /**
     * Health check a single proxy
     */
    async healthCheckProxy(proxy: ProxyConfig): Promise<{
        success: boolean;
        latencyMs?: number;
        error?: string;
    }> {
        return await this.healthChecker.checkProxy(proxy);
    }

    /**
     * Get an optimal proxy for use
     */
    getOptimalProxy(filter?: (proxy: ProxyConfig) => boolean): ProxyConfig | null {
        return this.poolManager.getOptimalProxy(filter);
    }

    /**
     * Make a request through an optimal proxy with rate limiting
     */
    public async makeRequest<T>(
        requestFn: (proxy: ProxyConfig | null) => Promise<T>,
        options?: {
            retryCount?: number;
            fallbackToDirect?: boolean;
            filter?: (proxy: ProxyConfig) => boolean;
            onProxySwitch?: (oldProxy: ProxyConfig | null, newProxy: ProxyConfig | null) => void;
        }
    ): Promise<T> {
        const {
            retryCount = 10,
            fallbackToDirect = false,
            filter,
            onProxySwitch
        } = options || {};
        this.logger = new LoggerService();

        this.logger.debug(`makeRequest called: fallbackToDirect=${fallbackToDirect}, retryCount=${retryCount}`);

        let lastProxy: ProxyConfig | null = null;
        let lastError: Error | null = null;
        const failedProxies = new Set<string>(); // Track failed proxies in this request cycle

        for (let attempt = 0; attempt < retryCount; attempt++) {
            this.logger.debug(`Attempt ${attempt + 1}/${retryCount}`);
            this.logger.debug(`Failed proxies in this cycle: ${Array.from(failedProxies).join(', ') || 'none'}`);

            try {
                // Create a filter that excludes already failed proxies in this cycle
                const combinedFilter = (proxy: ProxyConfig) => {
                    const proxyKey = `${proxy.ip}:${proxy.port}`;
                    const isFailed = failedProxies.has(proxyKey);
                    const passesCustomFilter = filter ? filter(proxy) : true;
                    return !isFailed && passesCustomFilter;
                };

                const proxy = this.poolManager.getOptimalProxy(combinedFilter);
                this.logger.debug(`Got proxy: ${proxy ? `${proxy.ip}:${proxy.port}` : 'null'}`);
                this.logger.debug(`Total proxies in pool: ${this.poolManager.getAllProxies().length}`);
                this.logger.debug(`Active proxies: ${this.poolManager.getActiveProxies().length}`);

                if (!proxy) {
                    this.logger.debug('No proxy available from pool after filtering');

                    // If we have failed proxies but no other options, clear and retry once
                    if (failedProxies.size > 0 && attempt < retryCount - 1) {
                        this.logger.debug('Clearing failed proxies cache to retry with all available proxies');
                        failedProxies.clear();
                        continue;
                    }

                    if (!fallbackToDirect) {
                        this.logger.error('No available proxies and fallbackToDirect is disabled');
                        throw new Error('No available proxies and fallbackToDirect is disabled');
                    }
                    this.logger.debug('Falling back to direct connection');

                    // Handle proxy switch callback for direct connection
                    if (attempt > 0 && lastProxy !== null && onProxySwitch) {
                        this.logger.debug(`Switching proxy from ${lastProxy.ip}:${lastProxy.port} to direct connection`);
                        onProxySwitch(lastProxy, null);
                    }

                    const result = await requestFn(null);
                    this.logger.debug('Direct connection request succeeded');
                    return result;
                }

                // Handle proxy switch callback
                if (attempt > 0 && lastProxy !== proxy && onProxySwitch) {
                    const fromProxy = lastProxy ? `${lastProxy.ip}:${lastProxy.port}` : 'direct';
                    const toProxy = `${proxy.ip}:${proxy.port}`;
                    this.logger.debug(`Switching proxy from ${fromProxy} to ${toProxy}`);
                    onProxySwitch(lastProxy, proxy);
                }

                lastProxy = proxy;
                const proxyKey = `${proxy.ip}:${proxy.port}`;

                try {
                    const result = await requestFn(proxy);

                    // Validate response if it's HTML content
                    if (typeof result === 'string') {
                        const isEmptyResponse = this.isEmptyResponse(result);
                        if (isEmptyResponse) {
                            this.logger.warn(`Empty/small response (${result.length} bytes) from proxy ${proxy.ip}:${proxy.port}`);
                            throw new Error(`EMPTY_RESPONSE_FROM_PROXY:${proxy.ip}:${proxy.port}`);
                        }
                    }

                    // Update metrics for successful request
                    this.poolManager.updateProxyMetrics(proxy.ip, true);

                    // Clear from failed set if it was there from previous attempts
                    failedProxies.delete(proxyKey);

                    this.logger.debug('Request succeeded through proxy');
                    return result;
                } catch (error: any) {
                    // Add to failed proxies set for this request cycle
                    failedProxies.add(proxyKey);
                    throw error;
                }
            } catch (error: any) {
                this.logger.error(`Request attempt ${attempt + 1} failed:`, error.message);

                // Check error type
                const isConnectionError = error.message.includes('ERR_CONNECTION_') ||
                    error.message.includes('ETIMEDOUT') ||
                    error.message.includes('ECONNREFUSED');
                const isEmptyResponse = error.message.includes('ERR_EMPTY_RESPONSE') ||
                    error.message.includes('EMPTY_RESPONSE_FROM_PROXY') ||
                    error.message.includes('Empty response');

                if (lastProxy) {
                    const proxyKey = `${lastProxy.ip}:${lastProxy.port}`;

                    if (isEmptyResponse) {
                        this.logger.warn(`Empty response from proxy ${lastProxy.ip}:${lastProxy.port} - marking as problematic`);
                        // Heavier penalty for empty responses
                        this.poolManager.updateProxyMetrics(lastProxy.ip, false, undefined, 'EMPTY_RESPONSE');

                        // Mark proxy as temporarily disabled in the pool
                        lastProxy.isActive = false;
                        setTimeout(() => {
                            if (lastProxy) {
                                lastProxy.isActive = true;
                                this.logger.debug(`Proxy ${lastProxy.ip}:${lastProxy.port} reactivated after timeout`);
                            }
                        }, 300000); // 5 minute timeout for empty response errors

                        // Add to failed set
                        failedProxies.add(proxyKey);
                    } else if (isConnectionError) {
                        this.logger.debug(`Connection error from proxy ${lastProxy.ip}:${lastProxy.port} - updating metrics`);
                        this.poolManager.updateProxyMetrics(lastProxy.ip, false);
                        failedProxies.add(proxyKey);
                    } else {
                        this.logger.debug(`Generic error from proxy ${lastProxy.ip}:${lastProxy.port} - updating metrics`);
                        this.poolManager.updateProxyMetrics(lastProxy.ip, false);
                        failedProxies.add(proxyKey);
                    }

                    // Delay before retrying
                    const delay = isEmptyResponse ? 500 * (attempt + 1) : 100 * (attempt + 1);
                    this.logger.debug(`Waiting ${delay}ms before retrying with different proxy...`);
                    await new Promise(resolve => setTimeout(resolve, delay));
                } else {
                    // No proxy was used (direct connection failed)
                    const delay = 100 * (attempt + 1);
                    this.logger.debug(`Retrying in ${delay}ms...`);
                    await new Promise(resolve => setTimeout(resolve, delay));
                }

                lastError = error;

                // Last attempt logic
                if (attempt === retryCount - 1) {
                    if (fallbackToDirect && lastProxy) {
                        // Try direct connection as last resort
                        try {
                            this.logger.debug('All proxies failed, trying direct connection as last resort');
                            if (onProxySwitch) {
                                onProxySwitch(lastProxy, null);
                            }
                            const result = await requestFn(null);
                            this.logger.debug('Direct connection succeeded as fallback');
                            return result;
                        } catch (directError) {
                            this.logger.error('Direct connection also failed:', directError);
                            throw lastError || new Error('Request failed after all retries');
                        }
                    } else {
                        throw lastError || new Error('Request failed after all retries');
                    }
                }
            }
        }

        this.logger.error('Request failed after all retries');
        throw lastError || new Error('Request failed after all retries');
    }

    /**
 * Check if response appears to be empty or invalid
 */
    private isEmptyResponse(content: string): boolean {
        // Check for very small responses
        if (content.length < 1000) {
            return true;
        }

        // Check for common error/empty response patterns
        const emptyPatterns = [
            /<html>\s*<head>\s*<\/head>\s*<body>\s*<\/body>\s*<\/html>/i,
            /<html>\s*<body>\s*<\/body>\s*<\/html>/i,
            /<html>\s*<\/html>/i,
            /error/i,
            /bad gateway/i,
            /service unavailable/i,
            /access denied/i,
            /forbidden/i,
            /empty response/i
        ];

        return emptyPatterns.some(pattern => pattern.test(content));
    }

    /**
     * Get all proxies
     */
    getAllProxies(): ProxyConfig[] {
        return this.poolManager.getAllProxies();
    }

    /**
     * Get active proxies
     */
    getActiveProxies(): ProxyConfig[] {
        return this.poolManager.getActiveProxies();
    }

    /**
     * Get a specific proxy by ID
     */
    getProxy(id: string): ProxyConfig | undefined {
        return this.poolManager.getProxy(id);
    }

    /**
     * Reset a proxy's error count and reactivate it
     */
    resetProxy(id: string): void {
        this.poolManager.resetProxy(id);
    }

    /**
     * Get pool statistics
     */
    getStats() {
        return this.poolManager.getStats();
    }

    /**
     * Get rate limiter usage statistics
     */
    getRateLimiterStats() {
        return this.rateLimiter.getCurrentUsage();
    }

    /**
     * Add a new proxy to the pool
     */
    async addProxy(proxy: ProxyConfig): Promise<{
        success: boolean;
        latencyMs?: number;
        error?: string;
    }> {
        const result = await this.healthChecker.checkProxy(proxy);

        if (result.success) {
            const proxies = this.poolManager.getAllProxies();
            const newProxies = [...proxies, proxy];
            await this.poolManager.loadProxies(newProxies);
        }

        return result;
    }

    /**
     * Remove a proxy from the pool
     */
    removeProxy(id: string): boolean {
        const proxies = this.poolManager.getAllProxies();
        const filteredProxies = proxies.filter(p => p.ip !== id);

        if (filteredProxies.length < proxies.length) {
            this.poolManager.loadProxies(filteredProxies);
            return true;
        }

        return false;
    }

    /**
     * Manually update proxy metrics
     */
    updateProxyMetrics(proxyId: string, success: boolean, latencyMs?: number): void {
        this.poolManager.updateProxyMetrics(proxyId, success, latencyMs);
    }

    /**
     * Batch add proxies with health checking
     */
    async addProxies(
        proxies: ProxyConfig[],
        onProgress?: (checked: number, total: number) => void
    ): Promise<{
        added: number;
        failed: number;
        results: Map<string, { success: boolean; latencyMs?: number; error?: string }>;
    }> {
        const results = await this.healthChecker.checkProxies(proxies, onProgress);

        const successfulProxies = proxies.filter(p => {
            const result = results.get(p.ip || `${p.ip}:${p.port}`);
            return result?.success;
        });

        if (successfulProxies.length > 0) {
            const currentProxies = this.poolManager.getAllProxies();
            const newProxies = [...currentProxies, ...successfulProxies];
            await this.poolManager.loadProxies(newProxies);
        }

        return {
            added: successfulProxies.length,
            failed: proxies.length - successfulProxies.length,
            results,
        };
    }
}

// Default export
export default ProxyRotationService;