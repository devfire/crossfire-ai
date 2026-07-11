import type {
  CreateRoundRequest,
  CreateRoundResponse,
  FormatDefinition,
  RoundActionName,
  RoundActionResponse,
  RoundState,
  Side,
} from "@crossfire/contracts";
import { apiBaseUrl } from "../config";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${res.status} ${res.statusText}: ${body}`);
  }
  return res.json() as Promise<T>;
}

export async function fetchFormats(): Promise<FormatDefinition[]> {
  const data = await request<{ formats: FormatDefinition[] }>("/v1/formats");
  return data.formats;
}

export async function createRound(
  body: CreateRoundRequest,
): Promise<RoundState> {
  const data = await request<CreateRoundResponse>("/v1/rounds", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return data.round;
}

export async function getRound(id: string): Promise<RoundState> {
  const data = await request<{ round: RoundState }>(`/v1/rounds/${id}`);
  return data.round;
}

export async function postAction(
  id: string,
  name: RoundActionName,
  opts: { side?: Side; ms?: number } = {},
): Promise<RoundState> {
  const data = await request<RoundActionResponse>(`/v1/rounds/${id}/actions`, {
    method: "POST",
    body: JSON.stringify({ name, ...opts }),
  });
  return data.round;
}

export type HealthInfo = {
  ok: boolean;
  stt?: {
    configured: string;
    active: string;
    elevenLabsKeyPresent: boolean;
    novaSonicConfigured: boolean;
  };
};

export async function healthCheck(): Promise<HealthInfo | null> {
  try {
    return await request<HealthInfo>("/health");
  } catch {
    return null;
  }
}
