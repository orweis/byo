export declare const DATABASE_MODULES: string[];
export declare function byoBoundaries(options?: { database?: string[]; ui?: string[]; lib?: string[]; server?: string[] }): {
  files: string[];
  rules: Record<string, unknown>;
}[];
