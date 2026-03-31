export interface ProxyConfig {
    ip: string;
    port: number;
    protocol: 'http' | 'https' | 'socks5';
    country?: string;
    anonymityLevel?: string;
    isp?: string;
    isActive: boolean;
    errorCount: number;
    successCount: number;
    lastUsed: Date;
    lastSuccess?: Date;
    lastError?: string;
    latencyMs?: number;
    errorTypes?: string[]; // Add error types tracking
    tags?: string[];
    username?: string;
    password?: string;
}

export interface RateLimitConfig {
    maxRequestsPerMinute: number;
    maxRequestsPerHour: number;
    maxConcurrentRequests: number;
    delayBetweenRequestsMs: number;
    retryAttempts: number;
    retryDelayMs: number;
    burstLimit?: number;
}

export interface RequestMetrics {
    id: string;
    timestamp: Date;
    proxyId?: string;
    url: string;
    method: string;
    success: boolean;
    responseTime: number;
    statusCode?: number;
    error?: string;
    retryCount: number;
    bytesTransferred?: number;
}

export interface ProxyRotationOptions {
    rateLimitConfig?: Partial<RateLimitConfig>;
    enableHealthChecks?: boolean;
    healthCheckIntervalMs?: number;
    maxProxyErrors?: number;
    proxyTimeoutMs?: number;
    requestTimeoutMs?: number;
    circuitBreakerThreshold?: number;
    circuitBreakerResetMs?: number;
}

export interface ProxyLoadOptions {
    proxies: ProxyConfig[];
    validateOnLoad?: boolean;
}

export interface RequestOptions {
    retryCount?: number;
    useProxy?: boolean;
    timeoutMs?: number;
    url: string;
    method?: string;
    proxyFilter?: (proxy: ProxyConfig) => boolean;
    circuitBreaker?: boolean;
}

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