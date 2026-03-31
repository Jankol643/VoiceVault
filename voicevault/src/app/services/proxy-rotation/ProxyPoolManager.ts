// src\app\services\proxy-rotation\ProxyPoolManager.ts

import { LoggerService } from '@/app/services/LoggerService';
import { ProxyConfig } from './types';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';

export class ProxyPoolManager extends EventEmitter {
    private proxies: Map<string, ProxyConfig>;
    private proxyStats: Map<string, {
        successRate: number;
        avgLatency: number;
        lastUsed: Date;
        failures: number;
    }>;
    private proxyFilePaths: string[];
    private loggerService: LoggerService;

    constructor() {
        super();
        this.loggerService = new LoggerService();
        this.proxies = new Map();
        this.proxyStats = new Map();
        this.proxyFilePaths = [];

        // Load proxies from PROXY_FILEPATH on initialization
        this.loadProxiesFromCSV().catch(error => {
            this.loggerService.error('Failed to load proxies from CSV', error);
        });
    }

    async loadProxies(proxies: ProxyConfig[]): Promise<void> {
        this.proxies.clear();
        this.proxyStats.clear();

        for (const proxy of proxies) {
            const proxyWithDefaults: ProxyConfig = {
                ...proxy,
                ip: proxy.ip,
                errorCount: proxy.errorCount || 0,
                successCount: proxy.successCount || 0,
                isActive: proxy.isActive !== false,
                lastUsed: proxy.lastUsed || new Date(0),
                latencyMs: proxy.latencyMs || 0,
                protocol: proxy.protocol || 'http'
            };

            this.proxies.set(proxyWithDefaults.ip, proxyWithDefaults);
            this.updateProxyStats(proxyWithDefaults.ip);
        }

        this.emit('proxiesLoaded', Array.from(this.proxies.values()));
        this.loggerService.info(`Loaded ${proxies.length} proxies into pool`);
    }

    async loadProxiesFromCSV(): Promise<void> {
        try {
            const proxyFilePath = process.env.PROXY_FILE_PATH || process.env.PROXY_FILEPATH;

            if (!proxyFilePath) {
                this.loggerService.warn('PROXY_FILE_PATH or PROXY_FILEPATH environment variable not set');
                return;
            }

            // Normalize the path for cross-platform compatibility
            const normalizedPath = path.normalize(proxyFilePath);
            this.loggerService.debug(`Loading proxies from CSV file: ${normalizedPath}`);

            if (!fs.existsSync(normalizedPath)) {
                this.loggerService.warn(`Proxy file not found: ${normalizedPath}`);
                return;
            }

            const csvContent = fs.readFileSync(normalizedPath, 'utf-8');
            const lines = csvContent.trim().split('\n');

            if (lines.length <= 1) {
                this.loggerService.warn(`Proxy file is empty or has only headers: ${proxyFilePath}`);
                return;
            }

            const allProxies: ProxyConfig[] = [];
            const headers = lines[0].split(',').map(h => h.trim().toLowerCase());

            for (let i = 1; i < lines.length; i++) {
                const proxyConfig = this.parseCSVLine(lines[i], headers, i, proxyFilePath);
                if (proxyConfig) {
                    allProxies.push(proxyConfig);
                }
            }

            if (allProxies.length === 0) {
                this.loggerService.warn('No valid proxies loaded from CSV file');
            } else {
                await this.loadProxies(allProxies);
                this.loggerService.info(`Successfully loaded ${allProxies.length} proxies from CSV file`);
            }
        } catch (error) {
            this.loggerService.error('Error loading proxies from CSV:', error);
            throw error;
        }
    }

    private parseCSVLine(line: string, headers: string[], lineNumber: number, filePath: string): ProxyConfig | null {
        const lineText = line.trim();
        if (!lineText) return null;

        try {
            const values = this.parseCSVValues(lineText);
            const proxy = this.mapHeadersToProxy(headers, values);

            if (!proxy.ip && !proxy.ip) {
                this.loggerService.warn(`Skipping proxy entry without host/ip at line ${lineNumber + 1}`);
                return null;
            }

            return this.createProxyConfig(proxy);
        } catch (lineError) {
            this.loggerService.warn(`Error parsing line ${lineNumber + 1} in ${filePath}:`, lineError);
            return null;
        }
    }

    private parseCSVValues(line: string): string[] {
        const values: string[] = [];
        let inQuotes = false;
        let currentValue = '';

        for (const char of line) {
            if (char === '"') {
                inQuotes = !inQuotes;
            } else if (char === ',' && !inQuotes) {
                values.push(currentValue.trim());
                currentValue = '';
            } else {
                currentValue += char;
            }
        }
        values.push(currentValue.trim());
        return values;
    }

    private mapHeadersToProxy(headers: string[], values: string[]): any {
        const proxy: any = {};
        headers.forEach((header, index) => {
            if (index < values.length && values[index]) {
                proxy[header] = values[index];
            }
        });
        return proxy;
    }

    private createProxyConfig(proxy: any): ProxyConfig {
        const protocols = this.parseProtocols(proxy.protocol || proxy.protocols);
        const protocol = protocols.length > 0 ? protocols[0] as 'http' | 'https' | 'socks5' : 'http';

        let port = 80;
        if (proxy.port) {
            const parsedPort = parseInt(proxy.port);
            if (!isNaN(parsedPort) && parsedPort > 0 && parsedPort <= 65535) {
                port = parsedPort;
            }
        }

        return {
            ip: proxy.ip,
            port: port,
            protocol: protocol,
            country: proxy.country || proxy.location || 'Unknown',
            anonymityLevel: proxy.anonymitylevel || proxy.anonymity || proxy.type || 'Unknown',
            isp: proxy.isp || proxy.provider || 'Unknown',
            latencyMs: parseInt(proxy.latency || proxy.latencyms || proxy.responsetime || '0') || 0,
            isActive: true,
            errorCount: 0,
            successCount: parseInt(proxy.successcount || proxy.uptimesuccesscount || '0') || 0,
            lastUsed: new Date(),
            lastSuccess: proxy.updated_at || proxy.lastchecked ? new Date(proxy.updated_at || proxy.lastchecked) : new Date(),
            tags: proxy.tags ? proxy.tags.split(',').map((t: string) => t.trim()) : []
        };
    }

    private parseProtocols(protocolsString: string): string[] {
        if (!protocolsString) return ['http'];

        try {
            // Remove quotes and brackets, then split
            const cleaned = protocolsString.replace(/[\[\]"']/g, '');
            return cleaned.split(',').map(p => p.trim().toLowerCase()).filter(p => p);
        } catch {
            return ['http'];
        }
    }

    getProxy(id: string): ProxyConfig | undefined {
        return this.proxies.get(id);
    }

    getAllProxies(): ProxyConfig[] {
        return Array.from(this.proxies.values());
    }

    getActiveProxies(): ProxyConfig[] {
        return this.getAllProxies().filter(p => p.isActive);
    }

    getOptimalProxy(filter?: (proxy: ProxyConfig) => boolean): ProxyConfig | null {
        let candidates = this.getActiveProxies();

        if (candidates.length === 0) {
            // If no active proxies, try to reactivate some
            const inactiveProxies = this.getAllProxies().filter(p => !p.isActive);
            if (inactiveProxies.length > 0) {
                // Reactivate the best inactive proxy
                const bestInactive = inactiveProxies.reduce((best, current) => {
                    const bestScore = this.calculateProxyScore(best);
                    const currentScore = this.calculateProxyScore(current);
                    return currentScore > bestScore ? current : best;
                });
                bestInactive.isActive = true;
                bestInactive.errorCount = Math.floor(bestInactive.errorCount / 2);
                candidates = [bestInactive];
            }
        }

        if (filter) {
            candidates = candidates.filter(filter);
        }

        if (candidates.length === 0) {
            return null;
        }

        // Score based on success rate, latency, and recency
        const scoredProxies = candidates.map(proxy => ({
            proxy,
            score: this.calculateProxyScore(proxy)
        }));

        // Sort by score descending
        scoredProxies.sort((a, b) => b.score - a.score);

        // Return the best proxy
        return scoredProxies[0].proxy;
    }

    updateProxyMetrics(
        proxyId: string,
        success: boolean,
        latencyMs?: number,
        errorType?: string // Add error type parameter
    ): void {
        const proxy = this.proxies.get(proxyId);
        if (!proxy) return;

        if (success) {
            proxy.successCount++;
            proxy.lastSuccess = new Date();
            if (latencyMs !== undefined) {
                proxy.latencyMs = latencyMs;
            }
        } else {
            proxy.errorCount++;
            proxy.lastError = new Date().toISOString();

            // Track error types
            if (!proxy.errorTypes) {
                proxy.errorTypes = [];
            }
            if (errorType && !proxy.errorTypes.includes(errorType)) {
                proxy.errorTypes.push(errorType);
            }

            // More aggressive deactivation for empty responses
            const isEmptyResponse = errorType?.includes('EMPTY_RESPONSE');

            if (isEmptyResponse) {
                // Empty responses are particularly problematic - deactivate faster
                if (proxy.errorCount >= 3) {
                    proxy.isActive = false;
                    this.emit('proxyDeactivated', { ...proxy, reason: 'empty_response' });
                }
            } else if (proxy.errorCount >= 5 && proxy.successCount < 10) {
                proxy.isActive = false;
                this.emit('proxyDeactivated', proxy);
            } else if (proxy.errorCount >= 10) {
                proxy.isActive = false;
                this.emit('proxyDeactivated', proxy);
            }
        }

        proxy.lastUsed = new Date();
        this.updateProxyStats(proxyId);
    }

    resetProxy(proxyId: string): void {
        const proxy = this.proxies.get(proxyId);
        if (proxy) {
            proxy.errorCount = Math.max(0, Math.floor(proxy.errorCount / 2));
            proxy.isActive = true;
            proxy.lastSuccess = new Date();
            this.emit('proxyReactivated', proxy);
            this.updateProxyStats(proxyId);
        }
    }

    resetAllInactiveProxies(): number {
        const inactiveProxies = this.getAllProxies().filter(p => !p.isActive);
        inactiveProxies.forEach(proxy => {
            proxy.errorCount = Math.max(0, Math.floor(proxy.errorCount / 2));
            proxy.isActive = true;
            proxy.lastSuccess = new Date();
            this.updateProxyStats(proxy.ip);
        });

        this.emit('proxiesReactivated', inactiveProxies);
        return inactiveProxies.length;
    }

    private calculateProxyScore(proxy: ProxyConfig): number {
        const totalRequests = proxy.successCount + proxy.errorCount;
        const successRate = totalRequests > 0 ? proxy.successCount / totalRequests : 0.5;

        // Note: uptimeScore removed since upTime doesn't exist in ProxyConfig type
        const uptimeScore = 0.7; // Default value since upTime not in type

        const latencyScore = proxy.latencyMs && proxy.latencyMs > 0
            ? Math.max(0.1, 1 - (proxy.latencyMs / 10000)) // Normalize to 0-1, 10s max
            : 0.5;

        // Note: speedScore removed since speed doesn't exist in ProxyConfig type
        const speedScore = 0.5; // Default value since speed not in type

        // Weighted scoring with fallback to uptime if no usage history
        const baseScore = totalRequests > 0
            ? (successRate * 0.4) + (latencyScore * 0.3) + (speedScore * 0.2)
            : (uptimeScore * 0.6) + (latencyScore * 0.2) + (speedScore * 0.2);

        // Penalty for recent failures
        const failurePenalty = proxy.errorCount > 0
            ? Math.min(0.5, proxy.errorCount * 0.1)
            : 0;

        // Bonus for recent success
        const recencyBonus = proxy.lastSuccess
            ? Math.max(0, 0.3 - (Date.now() - proxy.lastSuccess.getTime()) / 3600000) // 1 hour window
            : 0;

        return Math.max(0, Math.min(1, baseScore - failurePenalty + recencyBonus));
    }

    private updateProxyStats(proxyId: string): void {
        const proxy = this.proxies.get(proxyId);
        if (!proxy) return;

        const totalRequests = proxy.successCount + proxy.errorCount;
        const successRate = totalRequests > 0 ? proxy.successCount / totalRequests : 0;

        this.proxyStats.set(proxyId, {
            successRate,
            avgLatency: proxy.latencyMs || 0,
            lastUsed: proxy.lastUsed || new Date(),
            failures: proxy.errorCount,
        });
    }

    public getStats() {
        const allProxies = this.getAllProxies();
        const activeProxies = this.getActiveProxies();

        const stats = {
            total: allProxies.length,
            active: activeProxies.length,
            inactive: allProxies.length - activeProxies.length,
            averageSuccessRate: 0,
            averageLatency: 0,
            // Note: averageSpeed removed since speed doesn't exist in ProxyConfig type
            totalRequests: 0,
            totalSuccesses: 0,
            totalFailures: 0,
        };

        if (allProxies.length > 0) {
            stats.totalRequests = allProxies.reduce((sum, p) => sum + p.successCount + p.errorCount, 0);
            stats.totalSuccesses = allProxies.reduce((sum, p) => sum + p.successCount, 0);
            stats.totalFailures = allProxies.reduce((sum, p) => sum + p.errorCount, 0);

            if (activeProxies.length > 0) {
                stats.averageSuccessRate = activeProxies.reduce((sum, p) => {
                    const total = p.successCount + p.errorCount;
                    return sum + (total > 0 ? p.successCount / total : 0.5);
                }, 0) / activeProxies.length;

                const proxiesWithLatency = activeProxies.filter(p => p.latencyMs && p.latencyMs > 0);
                if (proxiesWithLatency.length > 0) {
                    stats.averageLatency = proxiesWithLatency.reduce((sum, p) => sum + (p.latencyMs || 0), 0) / proxiesWithLatency.length;
                }

                // Note: averageSpeed calculation removed since speed doesn't exist in ProxyConfig type
            }
        }

        return stats;
    }

    getProxyDetails(id: string) {
        const proxy = this.getProxy(id);
        const stats = this.proxyStats.get(id);

        if (!proxy || !stats) return null;

        return {
            ...proxy,
            stats
        };
    }

    // New method to handle proxy exhaustion
    private ensureAvailableProxies(): boolean {
        const activeProxies = this.getActiveProxies();

        if (activeProxies.length === 0) {
            // Try to reactivate some proxies
            const reactivated = this.resetAllInactiveProxies();
            this.loggerService.debug(`Reactivated ${reactivated} proxies due to pool exhaustion`);
            return reactivated > 0;
        }

        return activeProxies.length > 0;
    }

    // Method to periodically refresh proxies from CSV
    private async refreshProxiesFromFile(): Promise<number> {
        const currentProxies = this.getAllProxies();
        const currentIds = new Set(currentProxies.map(p => p.ip));

        await this.loadProxiesFromCSV();
        const newProxies = this.getAllProxies();

        // Count newly added proxies
        const addedCount = newProxies.filter(p => !currentIds.has(p.ip)).length;

        this.emit('proxiesRefreshed', { added: addedCount, total: newProxies.length });
        return addedCount;
    }

    /**
 * Check if proxies are available
 */
    private hasProxies(): boolean {
        return this.proxies.size > 0;
    }

    /**
     * Get proxy count
     */
    private getProxyCount(): { total: number; active: number; inactive: number } {
        const allProxies = this.getAllProxies();
        const activeProxies = this.getActiveProxies();

        return {
            total: allProxies.length,
            active: activeProxies.length,
            inactive: allProxies.length - activeProxies.length
        };
    }
}