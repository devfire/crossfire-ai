import { config } from "../../config.js";
import { ElevenLabsSttProvider } from "./elevenlabs.js";
import { MockSttProvider } from "./mock.js";
import { NovaSonicSttProvider } from "./novaSonic.js";
import type { SttProvider, SttProviderId } from "./types.js";

export type { SttProvider, SttStream, SttProviderId, SttStreamHandlers } from "./types.js";
export { MockSttProvider } from "./mock.js";
export { ElevenLabsSttProvider } from "./elevenlabs.js";
export { NovaSonicSttProvider } from "./novaSonic.js";

let cached: SttProvider | null = null;

/** Resolve STT vendor once per process. Falls back to mock when key missing. */
export function getSttProvider(): SttProvider {
  if (cached) return cached;

  const requested = config.sttProvider;
  if (requested === "elevenlabs") {
    if (!config.elevenLabsApiKey) {
      console.warn(
        "[stt] STT_PROVIDER=elevenlabs but ELEVENLABS_API_KEY is empty — using mock",
      );
      cached = new MockSttProvider();
      return cached;
    }
    cached = new ElevenLabsSttProvider({
      apiKey: config.elevenLabsApiKey,
      baseWsUrl: config.elevenLabsWsUrl,
      modelId: config.elevenLabsSttModel,
      languageCode: config.elevenLabsSttLanguage,
      commitStrategy: "manual",
    });
    return cached;
  }

  if (requested === "nova-sonic") {
    cached = new NovaSonicSttProvider({
      region: config.novaSonicRegion,
      modelId: config.novaSonicModel,
    });
    return cached;
  }

  cached = new MockSttProvider();
  return cached;
}

export function activeSttProviderId(): SttProviderId {
  return getSttProvider().id;
}

/**
 * @internal Test-only: inject a provider (or null to reset) bypassing config.
 * Lets unit tests pin the mock provider regardless of STT_PROVIDER env.
 */
export function setSttProviderForTests(provider: SttProvider | null): void {
  cached = provider;
}
