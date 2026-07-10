# Speech-to-text: mock + ElevenLabs Scribe

## Architecture

```
Browser mic
  → audio.chunk (PCM s16le @ 16k base64)
  → SpeechSession (validate + RMS)
  → SttProvider
       ├ mock            (default, offline / CI)
       └ elevenlabs      (Scribe v2 Realtime WebSocket)
  → transcript.partial / transcript.final  (live WS → SPA)
```

API keys never leave `services/api`. The Vite SPA only receives contract events.

## Configuration

| Env | Default | Notes |
|-----|---------|-------|
| `STT_PROVIDER` | `mock` | `mock` or `elevenlabs` |
| `ELEVENLABS_API_KEY` | _(empty)_ | Required for elevenlabs; falls back to mock if missing |
| `ELEVENLABS_WS_URL` | `wss://api.elevenlabs.io` | Regional residencies supported |
| `ELEVENLABS_STT_MODEL` | `scribe_v2_realtime` | |
| `ELEVENLABS_STT_LANGUAGE` | `en` | ISO language code |

```bash
# local with ElevenLabs
export STT_PROVIDER=elevenlabs
export ELEVENLABS_API_KEY=sk_...
npm run dev:api
```

Check: `GET /health` → `{ stt: { configured, active, elevenLabsKeyPresent } }`.

## ElevenLabs protocol (server-side)

- **URL:** `wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v2_realtime&...`
- **Auth:** header `xi-api-key` (not browser single-use tokens)
- **Send:** `{ message_type: "input_audio_chunk", audio_base_64, commit, sample_rate }`
- **Recv:** `partial_transcript` · `committed_transcript` · `session_started` · errors
- **Commit:** manual strategy — we commit on `audio.mark` speech_end / ptt_up and on `end_speech`
- **Keyterms:** debate vocabulary biased via query param list

Reference: [Realtime STT API](https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime)

## Privacy

- Zero audio retention is an ElevenLabs enterprise option (`enable_logging=false`).
- Crossfire default: do not persist raw PCM; finals are session-scoped until DB lands.
- School deployments: complete vendor DPA before live youth tournaments.

## Swap vendors later

Add `services/api/src/speech/stt/deepgram.ts` implementing `SttProvider` and extend `getSttProvider()` — FE unchanged.
