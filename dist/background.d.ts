export declare const pidOf: (file: string) => number;
export declare const spawnDetached: (cwd: string, command: string[], out: string, pidFile: string) => void;
export declare const running: (cwd: string) => boolean;
export declare function stepping<T>(cwd: string, fn: () => Promise<T>): Promise<T>;
export declare function judging<T>(cwd: string, gate: () => T | Promise<T>): Promise<T>;
export declare function endRun(cwd: string, pid: number): Promise<void>;
export declare function background(cwd: string, command: string[], waitMs?: number, name?: string): Promise<string>;
