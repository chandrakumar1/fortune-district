/**
 * Single import point for the rules engine (ADR-0003: client → engine only).
 * Nothing else under apps/client imports the engine package directly. The
 * client uses it for display math and local pre-validation; the server's
 * verdict is always final.
 */
export * from '@fortune-district/engine';
