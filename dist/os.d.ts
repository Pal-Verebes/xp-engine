export declare function shell(): string;
export declare function withPath(env: NodeJS.ProcessEnv, dir: string): NodeJS.ProcessEnv;
export declare function executable(path: string): boolean;
export declare const onPath: (name: string) => boolean;
export declare const posixPath: (path: string) => string;
export declare const lf: (text: string) => string;
export declare const shQuote: (argv: string[]) => string;
