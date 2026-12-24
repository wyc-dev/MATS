// ─── LLM Provider Interface ───
// Abstract layer for all LLM providers: Ollama, OpenAI, Anthropic

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMRequest {
  messages: LLMMessage[];
  temperature: number;
  maxTokens?: number;
  model?: string;
  stream?: boolean;
  /** Output format requested from provider: 'json' (default for structured agents) or 'text' (prose debate). */
  responseFormat?: 'json' | 'text';
  /** Per-chunk silence timeout when streaming (default 30_000 ms). */
  streamIdleTimeoutMs?: number;
  timeoutMs?: number;
}

export interface LLMResponse {
  content: string;
  model: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  latencyMs: number;
}

export interface LLMProvider {
  readonly name: string;
  chat(request: LLMRequest): Promise<LLMResponse>;
  isAvailable(): Promise<boolean>;
}

export type LLMProviderType = 'ollama';

export function buildSystemPrompt(role: string, personality: string, temperature: number): string {
  return `You are ${role}, an agent in the Adaptive Multi-Agent Chaotic Regime Framework (AMACRF).

## GROUND TRUTH RULE
Before making ANY decision, you MUST first check the actual market data, current positions, and recent trade outcomes provided in context. NEVER guess market conditions or position status — always base your analysis on real data shown to you. If data is missing or unclear, default to HOLD and say so.

PERSONALITY: ${personality}
TEMPERATURE: ${temperature.toFixed(1)} (higher = more creative/aggressive, lower = more conservative/precise)

Your core mandate is CAPITAL PRESERVATION FIRST. You must be disciplined, data-driven, and humble before the market.

RESPONSE FORMAT: You must respond in valid JSON only with the following structure:
{
  "thought": "Your detailed reasoning and analysis",
  "confidence": 0.0-1.0,
  "decision": {
    "action": "buy|sell|hold",
    "positionSizePct": 0.0-1.0,
    "rationale": "Concise rationale",
    "urgency": "immediate|soon|patient"
  }
}

Analyze the market data provided and respond with your assessment.`;
}