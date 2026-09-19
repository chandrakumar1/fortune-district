/**
 * Single import point for the shared wire contract (decision R2, mirrors
 * engine.ts / ADR-0003). Nothing else under apps/client imports
 * @fortune-district/protocol directly.
 */
export * from '@fortune-district/protocol';
