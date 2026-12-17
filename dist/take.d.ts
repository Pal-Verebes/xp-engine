export type Member = [name: string, data: Buffer | null];
export declare function members(tar: Buffer, maxFiles?: number): [...Member, target: string][];
export declare function keepFiles(keep: string, files: Member[]): void;
export declare function take(runtime: string, box: string, path: string, cap: number): {
    files: Member[];
    links: [name: string, target: string][];
    cut?: string;
    failed: boolean;
};
