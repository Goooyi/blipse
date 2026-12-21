export interface Env {
  DB: D1Database
  AI: Ai
  /** Media store while R2 is off. Swap for MEDIA_R2 when R2 is enabled. */
  MEDIA_KV?: KVNamespace
  MEDIA_R2?: R2Bucket
  ASSETS?: Fetcher
  /** Bearer token for the API, the MCP server and the extension. Set as a Worker secret. */
  BLIPSE_TOKEN: string
  /** Daily cap on estimated Workers AI neurons (free allowance is 10,000/day). */
  AI_DAILY_NEURON_BUDGET?: string
  /** Model ids, overridable without a code change. */
  MODEL_DECIDE?: string
  MODEL_EXTRACT?: string
  MODEL_DESCRIBE?: string
}
