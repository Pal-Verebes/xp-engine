export declare const PROJECT_DIR = ".xp-engine";
export declare const uncommitted: (cwd: string, paths: string[]) => string[];
export declare const harnessTexts: (cwd: string) => [string, string][];
export declare const loadTexts: (texts: [string, string][]) => Promise<void>;
export declare function loadHarnesses(cwd: string): Promise<void>;
export declare const resetHarnesses: () => void;
