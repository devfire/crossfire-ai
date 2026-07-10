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
const sttProvider = sttRaw === "elevenlabs" ? "elevenlabs" : "mock";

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
  sttProvider: sttProvider as "mock" | "elevenlabs",
  elevenLabsApiKey: process.env.ELEVENLABS_API_KEY?.trim() || "",
  elevenLabsWsUrl: env("ELEVENLABS_WS_URL", "wss://api.elevenlabs.io"),
  elevenLabsSttModel: env("ELEVENLABS_STT_MODEL", "scribe_v2_realtime"),
  elevenLabsSttLanguage: env("ELEVENLABS_STT_LANGUAGE", "en"),
};
