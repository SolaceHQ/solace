/**
 * The experimental Nomad on-chain connector is off unless SOLACE_NOMAD_ENABLED is exactly "1".
 * Off, Solace behaves as it did before the connector existed: `nomad:agent:<id>` and the Nomad agent
 * CAIP form are not recognised, wallet investigations make no Nomad lookups, and the Nomad connectors
 * and example are not listed. Read per call (every page that uses it is rendered per request).
 */
export const nomadEnabled = () => process.env.SOLACE_NOMAD_ENABLED === "1";

/** Connector rows that exist only for the Nomad integration. */
export const NOMAD_CONNECTOR_IDS: readonly string[] = ["nomad-onchain", "nomad-runs"];
