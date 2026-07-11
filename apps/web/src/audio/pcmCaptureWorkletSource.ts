/**
 * AudioWorklet source loaded via Blob URL (not a `?url` import).
 * Keeps the worklet out of the main-module graph so HMR cannot drop
 * MicCapture exports when the worklet file changes shape.
 *
 * Processor name: "crossfire-pcm-capture" (keep in sync with MicCapture.ts).
 */
export const PCM_CAPTURE_PROCESSOR_NAME = "crossfire-pcm-capture" as const;

export const PCM_CAPTURE_WORKLET_SOURCE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const channels = inputs[0];
    const channel = channels && channels[0];
    if (!channel || channel.length === 0) {
      return true;
    }
    // Input buffers are reused each quantum — copy before transfer.
    const copy = new Float32Array(channel.length);
    copy.set(channel);
    this.port.postMessage({ type: "frame", samples: copy }, [copy.buffer]);
    return true;
  }
}

registerProcessor("${PCM_CAPTURE_PROCESSOR_NAME}", PcmCaptureProcessor);
`.trim();
