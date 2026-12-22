// LlmProvider — the one interface the agent loop talks to (spec §3 / §4.3).
//
// Provider-agnostic so the Shadow-stage bake-off can swap Claude / Gemini /
// OpenAI behind it without touching the loop. Each concrete client (claude.ts,
// gemini.ts, openai.ts — next step) adapts these shapes to its vendor format
// using the pure helpers in adapters.ts and calls the vendor SDK. Tool
// definitions come from the Plan 07 toolset (AgentToolDefinition).

import type { AgentToolDefinition } from '@/lib/agent/tools/types';
import type { ModelSpec } from './models';

/** An assistant tool call, normalized across providers. */
export interface LlmToolCall {
  /** Provider tool-call id (echoed back on the matching tool_result). */
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** Gemini-only: the opaque `thoughtSignature` returned on the functionCall part
   *  by thinking models. It MUST be echoed back verbatim on the same functionCall
   *  part in the next request, or Gemini 400s ("missing thought_signature").
   *  Ignored by Claude/OpenAI. */
  thoughtSignature?: string;
}

/** A tool result the loop feeds back on the next user turn. */
export interface LlmToolResult {
  type: 'tool_result';
  toolUseId: string;
  /** Serialized tool output (JSON string of a ToolResult, typically). */
  content: string;
  isError?: boolean;
  /** The tool's name. Optional for Claude/OpenAI (they key by id); REQUIRED by
   *  Gemini, whose functionResponse part carries the name. The loop populates it. */
  name?: string;
}

export interface LlmTextBlock {
  type: 'text';
  text: string;
}

/** A user turn is plain text or a set of tool results (after a tool_use turn). */
export interface LlmUserMessage {
  role: 'user';
  content: string | Array<LlmTextBlock | LlmToolResult>;
  /** Tool use the caller requires for this message. Models that reject a forced
   *  tool_choice get it as an instruction right after the message. It lives on the
   *  message so every request of a run repeats it: dropping it later would edit
   *  history and invalidate Claude's thinking blocks. */
  requestedTool?: LlmToolChoice;
}

/** An assistant turn carries its text and any tool calls it made. */
export interface LlmAssistantMessage {
  role: 'assistant';
  content: string;
  toolCalls?: LlmToolCall[];
  /** Claude-only: the response's content blocks exactly as received, thinking
   *  included. Sent back verbatim within a run so the model keeps its reasoning
   *  between tool calls. */
  claudeContent?: unknown[];
}

export type LlmMessage = LlmUserMessage | LlmAssistantMessage;

/**
 * How the model may use tools this turn:
 * - `auto`     — the model decides (default)
 * - `required` — the model MUST call some tool (Claude `any` / OpenAI `required`)
 * - `tool`     — force this specific tool (spec §4.2: force a quote tool on price turns)
 */
export type LlmToolChoice =
  | { type: 'auto' }
  | { type: 'required' }
  | { type: 'tool'; name: string };

export interface GenerateRequest {
  /** Stable identity + KB prefix (cached). */
  system: string;
  messages: LlmMessage[];
  tools: AgentToolDefinition[];
  toolChoice?: LlmToolChoice;
  maxTokens?: number;
}

export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
  /** Tokens served from the prompt cache (verify caching is actually hitting). */
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
}

export interface GenerateResult {
  /** Assistant text (may be empty when the turn is only tool calls). */
  text: string;
  toolCalls: LlmToolCall[];
  /** Claude-only: see LlmAssistantMessage.claudeContent. */
  claudeContent?: unknown[];
  usage?: LlmUsage;
  /** Vendor stop reason, normalized to a string (e.g. 'tool_use', 'end_turn'). */
  stopReason?: string;
}

export interface TranscribeInput {
  /** Base64-encoded audio (a voice note), or a fetchable reference. */
  data: string;
  mimeType: string;
}

/** A floor-plan image to read room dimensions from (spec §4.5). */
export interface ImageInput {
  /** Base64-encoded image bytes (jpeg/png — allowlisted in the webhook). */
  data: string;
  mimeType: string;
}

/** One room read from a floor-plan (inner wall-to-wall dimensions, meters). */
export interface ExtractedRoom {
  widthM: number;
  lengthM: number;
  /** Optional label seen on the plan (e.g. "xona 1"). */
  label?: string;
}

/** Rooms read from a floor-plan image. NEVER used to quote directly — the caller
 *  echoes them back for the customer to confirm first (spec §4.5). A plan may have
 *  MULTIPLE rooms (the common case for a house); all clearly-read rooms are returned. */
export interface ExtractedDimensions {
  /** True when ≥1 room's two inner dimensions were read clearly. */
  found: boolean;
  rooms: ExtractedRoom[];
  /** `low` (or !found) → don't echo numbers; ask for typed dims / escalate. */
  confidence: 'high' | 'low';
  /** Short note on what was seen / why unsure (staff-facing, not the customer). */
  note?: string;
  /** False when the image is clearly NOT construction-related (a product ad, a
   *  selfie, a meme…) — the caller then stays SILENT instead of asking for room
   *  dimensions. Absent/true = plan-like (preserves the old fallback). */
  isPlanLike?: boolean;
}

export interface LlmProvider {
  /** Which registry model this provider instance drives. */
  readonly model: ModelSpec;
  generate(req: GenerateRequest): Promise<GenerateResult>;
  /** Voice-note STT — implemented only by the Google provider (spec §3). */
  transcribe?(audio: TranscribeInput): Promise<string>;
  /** Floor-plan dimension reading — vision-capable providers only (spec §4.5).
   *  Returns parsed dimensions; the caller echoes them to the customer to confirm
   *  before any calculation, and never quotes off a misread sketch. */
  extractDimensions?(image: ImageInput): Promise<ExtractedDimensions>;
}
