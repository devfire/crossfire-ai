function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) {
    throw new Error(`Missing required env: ${name}`);
  }
  return v;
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
};
