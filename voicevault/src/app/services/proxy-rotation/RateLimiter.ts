// src\app\services\proxy - rotation\RateLimiter.ts

export class RateLimiter {
    private requests: Array<{ timestamp: number; weight: number }> = [];
    private concurrentRequests = 0;

    constructor(
        private config: {
            maxRequestsPerMinute: number;
            maxRequestsPerHour: number;
            maxConcurrentRequests: number;
            delayBetweenRequestsMs: number;
            burstLimit?: number;
        }
    ) { }

    async acquire(weight: number = 1): Promise<void> {
        const now = Date.now();

        // Check and enforce rate limits
        await this.enforceMinuteLimit(now, weight);
        await this.enforceHourLimit(now, weight);
        await this.enforceConcurrentLimit();
        await this.enforceDelay(now);

        // Record this request
        this.requests.push({ timestamp: now, weight });
        this.concurrentRequests++;

        // Clean up old requests
        this.cleanupOldRequests(now);
    }

    release(): void {
        this.concurrentRequests = Math.max(0, this.concurrentRequests - 1);
    }

    private async enforceMinuteLimit(now: number, weight: number): Promise<void> {
        const oneMinuteAgo = now - 60000;
        const minuteRequests = this.requests
            .filter(r => r.timestamp > oneMinuteAgo)
            .reduce((sum, r) => sum + r.weight, 0);

        if (minuteRequests + weight > this.config.maxRequestsPerMinute) {
            const oldestRequest = this.requests.find(r => r.timestamp > oneMinuteAgo);
            if (oldestRequest) {
                const waitTime = 60000 - (now - oldestRequest.timestamp);
                if (waitTime > 0) {
                    await this.delay(waitTime);
                }
            }
        }
    }

    private async enforceHourLimit(now: number, weight: number): Promise<void> {
        const oneHourAgo = now - 3600000;
        const hourRequests = this.requests
            .filter(r => r.timestamp > oneHourAgo)
            .reduce((sum, r) => sum + r.weight, 0);

        if (hourRequests + weight > this.config.maxRequestsPerHour) {
            const oldestRequest = this.requests[0];
            if (oldestRequest) {
                const waitTime = 3600000 - (now - oldestRequest.timestamp);
                if (waitTime > 0) {
                    await this.delay(waitTime);
                }
            }
        }
    }

    private async enforceConcurrentLimit(): Promise<void> {
        while (this.concurrentRequests >= this.config.maxConcurrentRequests) {
            await this.delay(50); // Small delay to prevent tight loop
        }
    }

    private async enforceDelay(now: number): Promise<void> {
        const lastRequest = this.requests[this.requests.length - 1];
        if (lastRequest && this.config.delayBetweenRequestsMs > 0) {
            const timeSinceLastRequest = now - lastRequest.timestamp;
            if (timeSinceLastRequest < this.config.delayBetweenRequestsMs) {
                await this.delay(this.config.delayBetweenRequestsMs - timeSinceLastRequest);
            }
        }
    }

    private cleanupOldRequests(now: number): void {
        const oneHourAgo = now - 3600000;
        this.requests = this.requests.filter(r => r.timestamp > oneHourAgo);
    }

    private delay(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    getCurrentUsage() {
        const now = Date.now();
        const oneMinuteAgo = now - 60000;
        const oneHourAgo = now - 3600000;

        return {
            minute: this.requests.filter(r => r.timestamp > oneMinuteAgo).reduce((sum, r) => sum + r.weight, 0),
            hour: this.requests.filter(r => r.timestamp > oneHourAgo).reduce((sum, r) => sum + r.weight, 0),
            concurrent: this.concurrentRequests,
            config: this.config,
        };
    }
}