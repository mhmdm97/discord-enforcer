import type {
  GeminiCheckInResponse,
  GeminiComposeResponse,
  GeminiGreetingResponse,
} from "./types.ts";

const GEMINI_API_BASE =
  "https://generativelanguage.googleapis.com/v1beta/models";

const CHECK_IN_SCHEMA = {
  type: "OBJECT",
  properties: {
    replies: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          channelId: { type: "STRING" },
          replyToMessageId: { type: "STRING" },
          action: { type: "STRING", enum: ["reply", "ignore"] },
          content: { type: "STRING" },
        },
        required: ["channelId", "replyToMessageId", "action", "content"],
      },
    },
    memoryUpdate: {
      type: "OBJECT",
      nullable: true,
      properties: {
        type: { type: "STRING", enum: ["quirk", "lore", "impression"] },
        key: { type: "STRING" },
        value: { type: "STRING" },
        username: { type: "STRING", nullable: true },
      },
      required: ["type", "key", "value"],
    },
    logSummary: { type: "STRING" },
  },
  required: ["replies", "memoryUpdate", "logSummary"],
} as const;

const GREETING_SCHEMA = {
  type: "OBJECT",
  properties: {
    content: { type: "STRING" },
    logSummary: { type: "STRING" },
  },
  required: ["content", "logSummary"],
} as const;

const COMPOSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    content: { type: "STRING" },
    logSummary: { type: "STRING" },
    memoryUpdate: {
      type: "OBJECT",
      nullable: true,
      properties: {
        type: { type: "STRING", enum: ["quirk", "lore", "impression"] },
        key: { type: "STRING" },
        value: { type: "STRING" },
        username: { type: "STRING", nullable: true },
      },
      required: ["type", "key", "value"],
    },
  },
  required: ["content", "logSummary", "memoryUpdate"],
} as const;

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
}

async function callGeminiJson<T>(
  apiKey: string,
  model: string,
  systemInstruction: string,
  userPrompt: string,
  responseSchema: Record<string, unknown>,
  temperature: number,
  fetchImpl: typeof fetch,
): Promise<T> {
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      system_instruction: {
        parts: [{ text: systemInstruction }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        temperature,
        responseMimeType: "application/json",
        responseSchema,
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`Gemini generateContent failed: HTTP ${response.status}`);
  }

  const data = (await response.json()) as GeminiApiResponse;
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error("Gemini returned an empty response payload");
  }

  return JSON.parse(text) as T;
}

export async function generateCheckInPlan(
  apiKey: string,
  model: string,
  systemInstruction: string,
  userPrompt: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GeminiCheckInResponse> {
  return callGeminiJson<GeminiCheckInResponse>(
    apiKey,
    model,
    systemInstruction,
    userPrompt,
    CHECK_IN_SCHEMA,
    0.6,
    fetchImpl,
  );
}

export async function generateMorningGreeting(
  apiKey: string,
  model: string,
  systemInstruction: string,
  userPrompt: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GeminiGreetingResponse> {
  return callGeminiJson<GeminiGreetingResponse>(
    apiKey,
    model,
    systemInstruction,
    userPrompt,
    GREETING_SCHEMA,
    0.7,
    fetchImpl,
  );
}

export async function generateAdminMessage(
  apiKey: string,
  model: string,
  systemInstruction: string,
  userPrompt: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GeminiComposeResponse> {
  return callGeminiJson<GeminiComposeResponse>(
    apiKey,
    model,
    systemInstruction,
    userPrompt,
    COMPOSE_SCHEMA,
    0.65,
    fetchImpl,
  );
}
