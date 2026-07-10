/**
 * Frontend talks only to env-configured API/WS bases.
 * Amplify Hosting sets VITE_* at build time (console env → process env).
 */
export const apiBaseUrl = (
  import.meta.env.VITE_API_BASE_URL || "http://localhost:8080"
).replace(/\/$/, "");

export const wsBaseUrl = (
  import.meta.env.VITE_WS_BASE_URL || "ws://localhost:8080"
).replace(/\/$/, "");

export function liveRoundUrl(roundId: string): string {
  return `${wsBaseUrl}/v1/rounds/${roundId}/live`;
}
