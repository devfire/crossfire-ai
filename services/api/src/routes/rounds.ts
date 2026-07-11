import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { FORMATS } from "@crossfire/contracts";
import { config } from "../config.js";
import {
  debateEngine,
  IllegalActionError,
  RoundNotFoundError,
} from "../debate/engine.js";
import {
  commitRoundSpeech,
  setPhaseForRound,
} from "../speech/roundSpeech.js";
import { activeSttProviderId } from "../speech/stt/index.js";
import { liveHub } from "../ws/hub.js";

const createBody = z.object({
  format: z.enum(["pf", "ld", "policy"]),
  mode: z.enum(["coach", "spar"]),
  resolution: z.string().min(1).max(2000),
  affLabel: z.string().max(120).optional(),
  negLabel: z.string().max(120).optional(),
});

const actionBody = z.object({
  name: z.enum([
    "start_round",
    "start_phase",
    "end_speech",
    "pause",
    "resume",
    "next_phase",
    "use_prep",
    "complete_round",
  ]),
  side: z.enum(["aff", "neg"]).optional(),
  ms: z.number().int().positive().optional(),
});

export async function registerRoundRoutes(app: FastifyInstance): Promise<void> {
  app.get("/health", async () => ({
    ok: true,
    service: "crossfire-api",
    stt: {
      configured: config.sttProvider,
      active: activeSttProviderId(),
      elevenLabsKeyPresent: Boolean(config.elevenLabsApiKey),
      novaSonicConfigured: Boolean(config.novaSonicRegion && config.novaSonicModel),
    },
    memory: {
      rounds: debateEngine.stats(),
      hubTrackedRounds: liveHub.trackedRoundIds().length,
    },
  }));

  app.get("/v1/formats", async () => ({
    formats: Object.values(FORMATS).map((f) => ({
      id: f.id,
      name: f.name,
      phases: f.phases,
      prepMs: f.prepMs,
    })),
  }));

  app.post("/v1/rounds", async (req, reply) => {
    const parsed = createBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "VALIDATION_ERROR",
        details: parsed.error.flatten(),
      });
    }
    const round = debateEngine.create(parsed.data);
    return reply.code(201).send({ round });
  });

  app.get<{ Params: { id: string } }>("/v1/rounds/:id", async (req, reply) => {
    try {
      const round = debateEngine.get(req.params.id);
      return { round };
    } catch (e) {
      if (e instanceof RoundNotFoundError) {
        return reply.code(404).send({ error: "NOT_FOUND", message: e.message });
      }
      throw e;
    }
  });

  app.post<{ Params: { id: string } }>(
    "/v1/rounds/:id/actions",
    async (req, reply) => {
      const parsed = actionBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: "VALIDATION_ERROR",
          details: parsed.error.flatten(),
        });
      }
      try {
        // Keep REST as a backup write path for tools/tests, but mirror the live
        // side effects: commit STT on end/complete and refresh speech phase.
        if (
          parsed.data.name === "end_speech" ||
          parsed.data.name === "complete_round"
        ) {
          commitRoundSpeech(req.params.id);
        }
        const round = debateEngine.apply(req.params.id, parsed.data.name, {
          side: parsed.data.side,
          ms: parsed.data.ms,
        });
        setPhaseForRound(req.params.id, round.phaseId);
        liveHub.snapshot(req.params.id, round);
        return { round };
      } catch (e) {
        if (e instanceof RoundNotFoundError) {
          return reply.code(404).send({ error: "NOT_FOUND", message: e.message });
        }
        if (e instanceof IllegalActionError) {
          return reply.code(409).send({ error: "ILLEGAL_ACTION", message: e.message });
        }
        throw e;
      }
    },
  );
}
