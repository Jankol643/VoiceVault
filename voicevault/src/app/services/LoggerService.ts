// services/LoggerService.ts

import fs from 'fs/promises';
import path from 'path';
import { createWriteStream, WriteStream } from 'fs';
import { ProxyConfig } from '@/app/services/types/proxy.types';

export enum LogLevel {
    DEBUG = 'DEBUG',
    INFO = 'INFO',
    WARN = 'WARN',
    ERROR = 'ERROR',
    FATAL = 'FATAL'
}

export interface LogEntry {
    timestamp: Date;
    level: LogLevel;
    service: string;
    message: string;
    data?: any;
    error?: Error;
    correlationId?: string;
    proxy?: ProxyConfig;
    requestId?: string;
    callerInfo?: CallerInfo;
}

export interface LoggerConfig {
    logDir: string;
    logLevel: LogLevel;
    maxFileSize: number;
    maxFiles: number;
    enableConsole: boolean;
    enableFile: boolean;
    serviceName: string;
    includeCallerInfo: boolean;
    callerInfoDepth: number;
}

export interface CallerInfo {
    filePath: string;
    lineNumber: number;
    columnNumber: number | null;
    functionName: string;
    methodName: string;
}

export class LoggerService {
    private static instance: LoggerService;
    private config: LoggerConfig;
    private logStream: WriteStream | null = null;
    private currentLogFile: string = '';
    private currentFileSize: number = 0;

    constructor(config?: Partial<LoggerConfig>) {
        this.config = {
            logDir: path.join(process.cwd(), 'logs'),
            logLevel: process.env.LOG_LEVEL as LogLevel || LogLevel.INFO,
            maxFileSize: 10 * 1024 * 1024, // 10MB
            maxFiles: 10,
            enableConsole: true,
            enableFile: true,
            serviceName: 'ProxyRotationService',
            includeCallerInfo: true,
            callerInfoDepth: 5,
            ...config
        };

        this.initializeLogging().catch(console.error);
    }

    public static getInstance(config?: Partial<LoggerConfig>): LoggerService {
        if (!LoggerService.instance) {
            LoggerService.instance = new LoggerService(config);
        }
        return LoggerService.instance;
    }

    private getCallerInfo(depth: number = 0): CallerInfo | undefined {
        if (!this.config.includeCallerInfo) return undefined;

        try {
            const originalPrepareStackTrace = Error.prepareStackTrace;
            Error.prepareStackTrace = (_, stack) => stack;

            const error = new Error();
            const stack = error.stack as unknown as NodeJS.CallSite[];

            Error.prepareStackTrace = originalPrepareStackTrace;

            // Start from depth + 3 to skip:
            // 0: Error constructor
            // 1: getCallerInfo
            // 2: createLogEntry
            // 3: debug/info/warn/error/fatal method
            const callSiteIndex = depth + 3;

            if (stack && stack.length > callSiteIndex) {
                const callSite = stack[callSiteIndex];
                const fileName = callSite.getFileName();
                const lineNumber = callSite.getLineNumber();
                const columnNumber = callSite.getColumnNumber();
                const functionName = callSite.getFunctionName() || 'anonymous';
                const methodName = callSite.getMethodName() || functionName;

                // Only return if we have valid file information
                if (fileName && lineNumber) {
                    // Normalize the file path to be relative to project root
                    let filePath = fileName;
                    const projectRoot = process.cwd();

                    if (filePath.startsWith(projectRoot)) {
                        filePath = filePath.substring(projectRoot.length + 1);
                    }

                    // For TypeScript files compiled to JavaScript, try to show .ts extension
                    if (filePath.endsWith('.js') && !filePath.includes('node_modules')) {
                        const tsPath = filePath.replace(/\.js$/, '.ts');
                        filePath = tsPath;
                    }

                    return {
                        filePath,
                        lineNumber,
                        columnNumber,
                        functionName,
                        methodName
                    };
                }
            }
        } catch (error) {
            // Silently fail if we can't get caller info
        }

        return undefined;
    }

    private async initializeLogging(): Promise<void> {
        if (!this.config.enableFile) return;

        try {
            await fs.mkdir(this.config.logDir, { recursive: true });
            await this.rotateLogFileIfNeeded();
        } catch (error) {
            console.error('Failed to initialize logging:', error);
        }
    }

    private getLogLevelPriority(level: LogLevel): number {
        const priorities = {
            [LogLevel.DEBUG]: 0,
            [LogLevel.INFO]: 1,
            [LogLevel.WARN]: 2,
            [LogLevel.ERROR]: 3,
            [LogLevel.FATAL]: 4
        };
        return priorities[level];
    }

    private shouldLog(level: LogLevel): boolean {
        const currentPriority = this.getLogLevelPriority(this.config.logLevel);
        const messagePriority = this.getLogLevelPriority(level);
        return messagePriority >= currentPriority;
    }

    private async rotateLogFileIfNeeded(): Promise<void> {
        if (!this.config.enableFile) return;

        const now = new Date();
        const dateStr = now.toISOString().split('T')[0];
        const newLogFile = path.join(this.config.logDir, `${dateStr}.log`);

        if (newLogFile !== this.currentLogFile || this.currentFileSize >= this.config.maxFileSize) {
            await this.closeLogStream();
            await this.cleanupOldLogs();

            this.currentLogFile = newLogFile;
            this.currentFileSize = 0;

            try {
                const stats = await fs.stat(newLogFile).catch(() => null);
                if (stats) {
                    this.currentFileSize = stats.size;
                }
            } catch (error) {
                // File doesn't exist, that's fine
            }

            this.logStream = createWriteStream(this.currentLogFile, {
                flags: 'a',
                encoding: 'utf-8'
            });
        }
    }

    private async cleanupOldLogs(): Promise<void> {
        try {
            const files = await fs.readdir(this.config.logDir);
            const logFiles = files
                .filter(file => file.endsWith('.log'))
                .map(file => ({
                    name: file,
                    path: path.join(this.config.logDir, file),
                    time: fs.stat(path.join(this.config.logDir, file)).then(stat => stat.mtime.getTime())
                }));

            const resolvedFiles = await Promise.all(
                logFiles.map(async file => ({
                    ...file,
                    time: await file.time
                }))
            );

            resolvedFiles.sort((a, b) => b.time - a.time);

            for (let i = this.config.maxFiles - 1; i < resolvedFiles.length; i++) {
                await fs.unlink(resolvedFiles[i].path);
            }
        } catch (error) {
            // Don't throw error during cleanup
        }
    }

    private async closeLogStream(): Promise<void> {
        if (this.logStream) {
            return new Promise((resolve) => {
                this.logStream!.end(() => {
                    this.logStream = null;
                    resolve();
                });
            });
        }
    }

    private formatLogEntry(entry: LogEntry): string {
        const timestamp = entry.timestamp.toISOString();
        const level = entry.level.padEnd(5);
        const service = entry.service;
        const correlation = entry.correlationId ? `[${entry.correlationId}]` : '';
        const requestId = entry.requestId ? `{${entry.requestId}}` : '';
        const proxyInfo = entry.proxy ?
            `[${entry.proxy.ip}:${entry.proxy.port}${entry.proxy.protocol ? `/${entry.proxy.protocol}` : ''}]` : '';

        // Add caller info if available
        let callerInfo = '';
        if (entry.callerInfo) {
            const { filePath, lineNumber, columnNumber, methodName } = entry.callerInfo;
            callerInfo = ` [${filePath}:${lineNumber}:${columnNumber} ${methodName}()]`;
        }

        let logLine = `${timestamp} ${level} ${service}${correlation}${requestId}${proxyInfo}${callerInfo} ${entry.message}`;

        if (entry.data) {
            try {
                logLine += ` | Data: ${JSON.stringify(entry.data, null, 0)}`;
            } catch {
                logLine += ` | Data: [Circular or non-serializable]`;
            }
        }

        if (entry.error) {
            logLine += ` | Error: ${entry.error.message}`;
            if (entry.error.stack) {
                logLine += `\n${entry.error.stack}`;
            }
        }

        return logLine + '\n';
    }

    private formatMessage(message: any): string {
        if (typeof message === 'string') {
            return message;
        } else if (Array.isArray(message)) {
            return JSON.stringify(message, null, 0);
        } else if (message instanceof Error) {
            return message.message;
        } else if (typeof message === 'object' && message !== null) {
            try {
                return JSON.stringify(message, null, 0);
            } catch {
                return '[Object]';
            }
        } else {
            return String(message);
        }
    }

    private createLogEntry(level: LogLevel, message: any, data?: any, context?: Partial<LogEntry>, depth: number = 0): LogEntry {
        const formattedMessage = this.formatMessage(message);
        const callerInfo = this.getCallerInfo(depth);

        return {
            timestamp: new Date(),
            level,
            service: this.config.serviceName,
            message: formattedMessage,
            data,
            callerInfo,
            ...context
        };
    }

    public log(entry: LogEntry): void {
        if (!this.shouldLog(entry.level)) return;

        const formattedLog = this.formatLogEntry(entry);

        // Console output
        if (this.config.enableConsole) {
            const colors = {
                [LogLevel.DEBUG]: '\x1b[36m', // Cyan
                [LogLevel.INFO]: '\x1b[32m',  // Green
                [LogLevel.WARN]: '\x1b[33m',  // Yellow
                [LogLevel.ERROR]: '\x1b[31m', // Red
                [LogLevel.FATAL]: '\x1b[35m', // Magenta
            };
            const reset = '\x1b[0m';
            console.log(`${colors[entry.level]}${formattedLog.trim()}${reset}`);
        }

        // File output
        if (this.config.enableFile && this.logStream) {
            this.logStream.write(formattedLog);
            this.currentFileSize += Buffer.byteLength(formattedLog, 'utf-8');

            // Check if we need to rotate
            if (this.currentFileSize >= this.config.maxFileSize) {
                this.rotateLogFileIfNeeded().catch(console.error);
            }
        }
    }

    public debug(message: any, data?: any, context?: Partial<LogEntry>): void {
        this.log(this.createLogEntry(LogLevel.DEBUG, message, data, context));
    }

    public info(message: any, data?: any, context?: Partial<LogEntry>): void {
        this.log(this.createLogEntry(LogLevel.INFO, message, data, context));
    }

    public warn(message: any, data?: any, context?: Partial<LogEntry>, p0?: { correlationId: string | undefined; requestId: string; proxy?: ProxyConfig; }): void {
        this.log(this.createLogEntry(LogLevel.WARN, message, data, context));
    }

    public error(message: any, error?: Error | any, data?: any, context?: Partial<LogEntry>): void {
        const entry = this.createLogEntry(LogLevel.ERROR, message, data, context);
        if (error) {
            entry.error = error;
        }
        this.log(entry);
    }

    public fatal(message: any, error?: Error, data?: any, context?: Partial<LogEntry>): void {
        const entry = this.createLogEntry(LogLevel.FATAL, message, data, context);
        if (error) {
            entry.error = error;
        }
        this.log(entry);
    }

    public async flush(): Promise<void> {
        await this.closeLogStream();
    }

    public async cleanup(): Promise<void> {
        await this.flush();
    }
}

// Export singleton accessor
export const logger = LoggerService.getInstance();