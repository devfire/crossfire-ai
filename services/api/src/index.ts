import Fastify from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import { config } from "./config.js";
import { registerRoundRoutes } from "./routes/rounds.js";
import { registerLiveRoutes } from "./routes/live.js";
import { activeSttProviderId } from "./speech/stt/index.js";

async function main(): Promise<void> {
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
    },
    `Crossfire API listening on http://${config.host}:${config.port}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
