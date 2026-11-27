/**
 * Single import point for the rules engine (ARCHITECTURE §2: server → engine only).
 * Nothing else under apps/server imports the engine package directly.
 *
 * Stage 3 (engine-v0.1 → engine-v2 live cutover): repointed from
 * `@fortune-district/engine` to `@fortune-district/engine-v2`. This is the
 * ONLY line that changed in this file — the single-gateway architecture
 * itself (ARCHITECTURE §2) is unchanged; every other server source file
 * still reaches the engine exclusively through this module.
 */
export * from '@fortune-district/engine-v2';
