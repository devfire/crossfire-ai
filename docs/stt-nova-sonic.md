# Speech-to-text: Amazon Nova 2 Sonic

Amazon Nova 2 Sonic is a speech-to-speech model exposed through Amazon Bedrock's `InvokeModelWithBidirectionalStream` API. Crossfire uses the `USER` ASR `textOutput` events as normalized `transcript.final` messages; it intentionally discards the model's generated audio and assistant output.

## Configuration

| Env | Default | Notes |
|---|---|---|
| `STT_PROVIDER` | `mock` | Set to `nova-sonic` to enable this provider |
| `NOVA_SONIC_REGION` | `us-east-1` | Bedrock Region where the model is enabled |
| `NOVA_SONIC_MODEL` | `amazon.nova-2-sonic-v1:0` | Nova 2 Sonic model ID |
| AWS credentials | SDK default provider chain | Use an IAM role, workload credentials, a profile, or standard `AWS_*` variables; never `VITE_*` |

```bash
export STT_PROVIDER=nova-sonic
export NOVA_SONIC_REGION=us-east-1
export NOVA_SONIC_MODEL=amazon.nova-2-sonic-v1:0
npm run dev:api
```

The runtime principal requires permission to invoke the configured Bedrock model through `bedrock:InvokeModelWithBidirectionalStream`. Enable model access in the selected Region before starting the API.

## Streaming behavior

- The first incoming audio chunk lazily opens one Bedrock bidirectional stream per live speech session.
- The adapter sends `sessionStart`, `promptStart`, and `contentStart` before base64 PCM `audioInput` events.
- `audio.mark` `speech_end`, PTT-up, and explicit commit close the active audio content with `contentEnd`; the next chunk starts a new content block.
- Incoming `textOutput` events with `role: USER` become transcript finals. Assistant text/audio is ignored because Crossfire is an STT pipeline, not a voice agent.
- Input PCM retains the client sample rate (normally mono 16-bit little-endian, 16 kHz). The API accepts 8–48 kHz, provided the model accepts the forwarded format.
- A Nova Sonic connection has a documented eight-minute limit. Crossfire closes it when the live socket/session closes; it does not yet implement conversation-continuation renewal.

## Health and privacy

`GET /health` includes `stt.configured`, `stt.active`, and `stt.novaSonicConfigured`. `novaSonicConfigured` verifies only region/model configuration; authentication and Bedrock model access are checked when the lazy stream opens.

Raw PCM is not persisted by Crossfire. Audio is sent to Amazon Bedrock while a stream is active. Configure IAM, AWS account controls, and school privacy review appropriate to the deployment.

## References

- [Amazon Nova 2 Sonic model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-2-sonic.html)
- [Amazon Nova 2 Sonic getting started](https://docs.aws.amazon.com/nova/latest/nova2-userguide/sonic-getting-started.html)
- [Nova 2 Sonic input events](https://docs.aws.amazon.com/nova/latest/nova2-userguide/sonic-input-events.html)
