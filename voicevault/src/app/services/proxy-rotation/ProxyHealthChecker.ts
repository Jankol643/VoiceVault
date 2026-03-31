// src/app/services/proxy-rotation/ProxyHealthChecker.ts

import { ProxyConfig } from './types';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';

export class ProxyHealthChecker {
    constructor(
        private options: {
            healthCheckUrl?: string;
            timeoutMs?: number;
            maxConcurrentChecks?: number;
        } = {}
    ) {
        this.options = {
            healthCheckUrl: 'https://httpbin.org/ip',
            timeoutMs: 10000,
            maxConcurrentChecks: 5,
            ...options,
        };
    }

    async checkProxy(proxy: ProxyConfig): Promise<{
        success: boolean;
        latencyMs?: number;
        error?: string;
    }> {
        const startTime = Date.now();

        try {
            const agent = this.createProxyAgent(proxy);

            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), this.options.timeoutMs);

            const response = await fetch(this.options.healthCheckUrl!, {
                agent,
                signal: controller.signal,
                headers: {
                    'User-Agent': 'ProxyHealthChecker/1.0',
                },
            });

            clearTimeout(timeoutId);

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            const latencyMs = Date.now() - startTime;
            return { success: true, latencyMs };

        } catch (error: any) {
            return {
                success: false,
                error: error.message || 'Unknown error',
            };
        }
    }

    async checkProxies(
        proxies: ProxyConfig[],
        onProgress?: (checked: number, total: number) => void
    ): Promise<Map<string, { success: boolean; latencyMs?: number; error?: string }>> {
        const results = new Map();
        const total = proxies.length;
        let checked = 0;

        // Process proxies in batches to avoid overwhelming the system
        const batchSize = this.options.maxConcurrentChecks!;
        for (let i = 0; i < total; i += batchSize) {
            const batch = proxies.slice(i, i + batchSize);
            const batchPromises = batch.map(async (proxy) => {
                const result = await this.checkProxy(proxy);
                results.set(proxy.ip, result);
                checked++;
                onProgress?.(checked, total);
            });

            await Promise.allSettled(batchPromises);
        }

        return results;
    }

    private createProxyAgent(proxy: ProxyConfig) {
        const proxyUrl = proxy.username && proxy.password
            ? `${proxy.protocol}://${proxy.username}:${proxy.password}@${proxy.ip}:${proxy.port}`
            : `${proxy.protocol}://${proxy.ip}:${proxy.port}`;

        if (proxy.protocol === 'socks5') {
            return new SocksProxyAgent(proxyUrl);
        } else if (proxy.protocol === 'http' || proxy.protocol === 'https') {
            return new HttpsProxyAgent(proxyUrl);
        } else {
            throw new Error(`Unsupported proxy protocol: ${proxy.protocol}`);
        }
    }
}