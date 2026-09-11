/** Types for private-terms.mjs, imported by the TypeScript guard test. */
export declare const DEFAULT_TERMS_PATH: string;

export interface LoadedTerms {
  terms: string[];
  source: string;
}

export interface TermPattern {
  term: string;
  re: RegExp;
}

export declare function loadPrivateTerms(env?: NodeJS.ProcessEnv): LoadedTerms | null;
export declare function compileTermPatterns(terms: string[]): TermPattern[];
export declare function redact(term: string): string;
