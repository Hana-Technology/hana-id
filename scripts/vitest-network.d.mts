// Types for scripts/vitest-network.mjs (the vitest configs import it from TypeScript).
export declare const NETWORK_GUARD: string;
export declare const NETWORK_ALLOWED: Readonly<Record<string, string>>;
export declare function isLoopback(host: string | null | undefined): boolean;
export declare function refusal(what: string, host: string): Error;
export declare function refuseOutbound(request: Request): Promise<Response>;
export declare function installNetworkGuard(): void;
