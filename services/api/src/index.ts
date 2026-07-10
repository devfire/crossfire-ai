import Fastify from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import { config } from "./config.js";
import { debateEngine } from "./debate/engine.js";
import { registerRoundRoutes } from "./routes/rounds.js";
import { registerLiveRoutes } from "./routes/live.js";
import { activeSttProviderId } from "./speech/stt/index.js";
import { liveHub } from "./ws/hub.js";

async function main(): Promise<void> {
  // Wire eviction ↔ hub: never reap rounds with open sockets; drop room seq/history with the engine entry.
  debateEngine.configure({
    idleTtlMs: config.roundIdleTtlMs,
    completedTtlMs: config.roundCompletedTtlMs,
    maxRounds: config.roundMaxCount,
    isProtected: (id) => liveHub.subscriberCount(id) > 0,
    onEvict: (id, reason) => {
      liveHub.forgetRound(id);
      // logged after app exists via sweep interval below
      void reason;
    },
  });

  const app = Fastify({
    logger: { level: config.logLevel },
  });

  await app.register(cors, {
    origin: config.corsOrigins,
    methods: ["GET", "POST", "OPTIONS"],
  });
  await app.register(websocket);

  await registerRoundRoutes(app);
  await registerLiveRoutes(app);

  await app.listen({ host: config.host, port: config.port });
  app.log.info(
    {
      sttConfigured: config.sttProvider,
      sttActive: activeSttProviderId(),
      rounds: debateEngine.stats(),
    },
    `Crossfire API listening on http://${config.host}:${config.port}`,
  );

  if (config.roundSweepIntervalMs > 0) {
    const timer = setInterval(() => {
      const { evicted } = debateEngine.sweep();
      if (evicted.length > 0) {
        app.log.info(
          { evicted: evicted.length, remaining: debateEngine.size() },
          "evicted idle rounds",
        );
      }
    }, config.roundSweepIntervalMs);
    if (typeof timer === "object" && "unref" in timer) timer.unref();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
