import {
  BedrockRuntimeClient,
  InvokeModelWithBidirectionalStreamCommand,
  type InvokeModelWithBidirectionalStreamInput,
  type InvokeModelWithBidirectionalStreamOutput,
} from "@aws-sdk/client-bedrock-runtime";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { randomUUID } from "node:crypto";
import type {
  SttProvider,
  SttStream,
  SttStreamHandlers,
  SttWriteMeta,
} from "./types.js";

const MAX_PENDING_EVENTS = 100;

export interface NovaSonicSttConfig {
  /** AWS region hosting the Nova 2 Sonic model. */
  region: string;
  /** Default: amazon.nova-2-sonic-v1:0. */
  modelId: string;
}

type NovaEvent = { event: Record<string, unknown> };

interface NovaRuntime {
  send(
    command: InvokeModelWithBidirectionalStreamCommand,
  ): Promise<{ body?: AsyncIterable<InvokeModelWithBidirectionalStreamOutput> }>;
}

/**
 * Amazon Nova 2 Sonic adapter. The model is speech-to-speech, so this adapter
 * forwards only USER ASR text as Crossfire's speech-to-text transcript.
 */
export class NovaSonicSttProvider implements SttProvider {
  readonly id = "nova-sonic" as const;
  private readonly client: NovaRuntime;

  constructor(
    private readonly cfg: NovaSonicSttConfig,
    client?: NovaRuntime,
  ) {
    this.client =
      client ??
      new BedrockRuntimeClient({
        region: cfg.region,
        credentials: fromNodeProviderChain(),
      });
  }

  open(handlers: SttStreamHandlers): SttStream {
    return new NovaSonicSttStream(this.cfg, this.client, handlers);
  }
}

class NovaSonicSttStream implements SttStream {
  readonly provider = "nova-sonic" as const;
  private closed = false;
  private opening = false;
  private audioOpen = false;
  private closeRequested = false;
  private utteranceStartMs = Date.now();
  private promptName = randomUUID();
  private contentName = randomUUID();
  private readonly events: NovaEvent[] = [];
  private wakeNext: (() => void) | null = null;
  private activeUserContent = new Set<string>();

  constructor(
    private readonly cfg: NovaSonicSttConfig,
    private readonly client: NovaRuntime,
    private readonly handlers: SttStreamHandlers,
  ) {}

  write(meta: SttWriteMeta): void {
    if (this.closed || this.closeRequested) return;
    this.openIfNeeded(meta.sampleRate);
    this.ensureAudioContent(meta.sampleRate);
    this.enqueue({
      event: {
        audioInput: {
          promptName: this.promptName,
          contentName: this.contentName,
          content: meta.dataBase64,
        },
      },
    });
  }

  mark(event: "speech_start" | "speech_end" | "ptt_down" | "ptt_up"): void {
    if (this.closed || this.closeRequested) return;
    if (event === "speech_start" || event === "ptt_down") {
      this.utteranceStartMs = Date.now();
      return;
    }
    this.commit();
  }

  commit(): void {
    if (this.closed || this.closeRequested || !this.audioOpen) return;
    this.enqueue({
      event: {
        contentEnd: {
          promptName: this.promptName,
          contentName: this.contentName,
        },
      },
    });
    this.audioOpen = false;
  }

  close(): void {
    if (this.closed || this.closeRequested) return;
    this.commit();
    this.enqueue({ event: { promptEnd: { promptName: this.promptName } } });
    this.enqueue({ event: { sessionEnd: {} } });
    this.closeRequested = true;
    this.wake();
  }

  private openIfNeeded(sampleRate: number): void {
    if (this.opening) return;
    this.opening = true;
    this.enqueue({
      event: {
        sessionStart: {
          inferenceConfiguration: { maxTokens: 256, topP: 0.9, temperature: 0.2 },
        },
      },
    });
    this.enqueue({
      event: {
        promptStart: {
          promptName: this.promptName,
          textOutputConfiguration: { mediaType: "text/plain" },
          audioOutputConfiguration: {
            mediaType: "audio/lpcm",
            sampleRateHertz: 24_000,
            sampleSizeBits: 16,
            channelCount: 1,
            voiceId: "tiffany",
            encoding: "base64",
            audioType: "SPEECH",
          },
        },
      },
    });
    // Nova Sonic requires the first content block to have the SYSTEM role.
    this.sendSystemContent();
    this.ensureAudioContent(sampleRate);
    void this.startResponseLoop();
  }

  /**
   * Sends a minimal SYSTEM text content block. Nova Sonic requires the first
   * contentStart to carry role=SYSTEM before any USER audio content.
   */
  private sendSystemContent(): void {
    const systemContentName = randomUUID();
    this.enqueue({
      event: {
        contentStart: {
          promptName: this.promptName,
          contentName: systemContentName,
          type: "TEXT",
          role: "SYSTEM",
          interactive: false,
          textInputConfiguration: { mediaType: "text/plain" },
        },
      },
    });
    this.enqueue({
      event: {
        textInput: {
          promptName: this.promptName,
          contentName: systemContentName,
          content: "You are a helpful assistant.",
        },
      },
    });
    this.enqueue({
      event: {
        contentEnd: {
          promptName: this.promptName,
          contentName: systemContentName,
        },
      },
    });
  }

  private ensureAudioContent(sampleRate: number): void {
    if (this.audioOpen) return;
    this.contentName = randomUUID();
    this.activeUserContent.add(this.contentName);
    this.audioOpen = true;
    this.enqueue({
      event: {
        contentStart: {
          promptName: this.promptName,
          contentName: this.contentName,
          type: "AUDIO",
          role: "USER",
          interactive: true,
          audioInputConfiguration: {
            mediaType: "audio/lpcm",
            sampleRateHertz: sampleRate,
            sampleSizeBits: 16,
            channelCount: 1,
            audioType: "SPEECH",
            encoding: "base64",
          },
        },
      },
    });
  }

  private async startResponseLoop(): Promise<void> {
    try {
      const response = await this.client.send(
        new InvokeModelWithBidirectionalStreamCommand({
          modelId: this.cfg.modelId,
          body: this.inputEvents(),
        }),
      );
      this.handlers.onReady?.({ provider: "nova-sonic" });
      if (!response.body) throw new Error("Bedrock did not return a stream body");
      for await (const output of response.body) {
        this.onOutput(output);
      }
    } catch (error) {
      if (!this.closed && !this.closeRequested) {
        this.handlers.onError(
          "NOVA_SONIC_STREAM",
          error instanceof Error ? error.message : "Nova Sonic stream failed",
        );
      }
    }
  }

  private async *inputEvents(): AsyncIterable<InvokeModelWithBidirectionalStreamInput> {
    while (!this.closeRequested || this.events.length > 0) {
      const next = this.events.shift();
      if (!next) {
        await new Promise<void>((resolve) => {
          this.wakeNext = resolve;
        });
        continue;
      }
      yield { chunk: { bytes: new TextEncoder().encode(JSON.stringify(next)) } };
    }
  }

  private onOutput(output: InvokeModelWithBidirectionalStreamOutput): void {
    const bytes = output.chunk?.bytes;
    if (!bytes) return;
    let payload: { event?: Record<string, unknown> };
    try {
      payload = JSON.parse(new TextDecoder().decode(bytes)) as {
        event?: Record<string, unknown>;
      };
    } catch {
      return;
    }
    const textOutput = payload.event?.textOutput as
      | { content?: unknown; contentName?: unknown; role?: unknown }
      | undefined;
    if (!textOutput || textOutput.role !== "USER") return;
    const contentName =
      typeof textOutput.contentName === "string" ? textOutput.contentName : "";
    if (contentName && !this.activeUserContent.has(contentName)) return;
    const text =
      typeof textOutput.content === "string" ? textOutput.content.trim() : "";
    if (!text) return;
    const t1Ms = Date.now();
    this.handlers.onFinal({ text, t0Ms: this.utteranceStartMs, t1Ms });
    this.utteranceStartMs = t1Ms;
  }

  private enqueue(event: NovaEvent): void {
    if (this.events.length >= MAX_PENDING_EVENTS) this.events.shift();
    this.events.push(event);
    this.wake();
  }

  private wake(): void {
    const wake = this.wakeNext;
    this.wakeNext = null;
    wake?.();
  }
}
