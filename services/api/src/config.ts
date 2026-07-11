import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Minimal monorepo .env loader (no dotenv dependency). Does not override existing env. */
function loadEnvFiles(): void {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../../.env"),
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../../.env"),
  ];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
    break;
  }
}

loadEnvFiles();

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) {
    throw new Error(`Missing required env: ${name}`);
  }
  return v;
}

const sttRaw = env("STT_PROVIDER", "mock").toLowerCase();
const sttProvider =
  sttRaw === "elevenlabs" || sttRaw === "nova-sonic" ? sttRaw : "mock";

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Env ${name} must be a non-negative number (got ${raw})`);
  }
  return Math.floor(n);
}

export const config = {
  host: env("HOST", "0.0.0.0"),
  port: Number(env("PORT", "8080")),
  corsOrigins: env(
    "CORS_ORIGINS",
    "http://localhost:5173,http://127.0.0.1:5173",
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  logLevel: env("LOG_LEVEL", "info"),
  sttProvider: sttProvider as "mock" | "elevenlabs" | "nova-sonic",
  elevenLabsApiKey: process.env.ELEVENLABS_API_KEY?.trim() || "",
  elevenLabsWsUrl: env("ELEVENLABS_WS_URL", "wss://api.elevenlabs.io"),
  elevenLabsSttModel: env("ELEVENLABS_STT_MODEL", "scribe_v2_realtime"),
  elevenLabsSttLanguage: env("ELEVENLABS_STT_LANGUAGE", "en"),
  novaSonicRegion: env("NOVA_SONIC_REGION", "us-east-1"),
  novaSonicModel: env("NOVA_SONIC_MODEL", "amazon.nova-2-sonic-v1:0"),
  /** Drop idle setup/live/paused rounds after this idle time (default 2h). 0 = off. */
  roundIdleTtlMs: envInt("ROUND_IDLE_TTL_MS", 2 * 60 * 60_000),
  /** Drop completed rounds after this idle time (default 30m). 0 = off. */
  roundCompletedTtlMs: envInt("ROUND_COMPLETED_TTL_MS", 30 * 60_000),
  /** Hard cap on in-memory rounds (default 100). 0 = unlimited. */
  roundMaxCount: envInt("ROUND_MAX_COUNT", 100),
  /** How often to run TTL sweep (default 60s). */
  roundSweepIntervalMs: envInt("ROUND_SWEEP_INTERVAL_MS", 60_000),
};
