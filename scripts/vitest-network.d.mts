// Types for scripts/vitest-network.mjs (the vitest configs and its tests import it from TypeScript).
export declare const NETWORK_GUARD: string;
export declare const NETWORK_TEARDOWN: string;
export declare const NETWORK_ALLOWED: Readonly<Record<string, string>>;
export declare const REFUSALS_KEY: string;
export declare function isLoopback(host: string | null | undefined): boolean;
export declare function isInvalidName(host: unknown): boolean;
export declare function currentTestFile(): string | null;
export declare function refusals(): { what: string; host: string; file: string | null }[];
export declare function refusal(what: string, host: string): Error;
export declare function refuseOutbound(request: Request): Promise<Response>;
export declare function connectHost(args: unknown[]): string | null;
export declare function requestHost(args: unknown[]): string | null;
export declare function datagramHost(args: unknown[], from: number): string | null;
export declare function answerOutbound(answers: Record<string, (request: Request) => Response | Promise<Response>>): (request: Request) => Promise<Response>;
