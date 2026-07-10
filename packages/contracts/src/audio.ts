/** Shared audio stream constants (client capture + server gateway). */

export const AUDIO_CODEC_PCM_S16LE = "pcm_s16le" as const;

/** Target rate for STT vendors; client downsamples to this when possible. */
export const TARGET_PCM_SAMPLE_RATE = 16_000;

/** Prefer ~20ms frames at 16kHz mono s16le. */
export const TARGET_PCM_FRAME_SAMPLES = 320;

export type AudioCodec = typeof AUDIO_CODEC_PCM_S16LE | "opus";
