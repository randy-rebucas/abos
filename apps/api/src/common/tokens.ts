/** Dependency-injection tokens. Every constructor parameter uses an explicit @Inject (no decorator metadata). */
export const CONFIG = Symbol('CONFIG');
export const DB = Symbol('DB');
export const REDIS = Symbol('REDIS');
