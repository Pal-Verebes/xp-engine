import { type FolderOptions } from './folder.js';
import { type Check } from './workflow.js';
export declare function folderCheck(folder: string, cwd: string, opts: FolderOptions): Promise<Check[]>;
