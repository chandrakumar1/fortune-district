/**
 * Single import point for the rules engine (ADR-0003: client → engine only).
 * Nothing else under apps/client imports the engine package directly. The
 * client uses it for display math and local pre-validation; the server's
 * verdict is always final.
 *
 * Stage 4 (engine-v0.1 → engine-v2 client migration): repointed from
 * `@fortune-district/engine` to `@fortune-district/engine-v2`. This is the
 * only line that changed in this file — the single-gateway architecture
 * itself is unchanged, mirroring the same repoint already done server-side
 * (Stage 3) and for packages/protocol (Stage 2).
 */
export * from '@fortune-district/engine-v2';
