import type { AudioMime, ImageMime, ToolCall, VideoMime } from "../types.js";
import type {
  ImageBackground,
  ImageOutputFormat,
  ImagePromptMode,
} from "../config/imageOptions.js";
import type { ToolDefinition } from "../tools/types.js";
import type { AssembledMessage } from "../context/assemble.js";
import type { VideoCreateMode, VideoRatio, VideoResolution } from "./videoGeneration.js";
import type { SpeechFormat } from "./volcSpeech.js";

export interface LlmStreamChunk {
  type: "text" | "reasoning" | "tool_call_delta" | "usage" | "warning" | "error";
  text?: string;
  tool_call?: ToolCall;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  /** A request-shape fallback the provider had to make. The runtime records it as a warning. */
  warning?: string;
  error?: string;
}

export interface LlmChatRequest {
  messages: AssembledMessage[];
  tools: ToolDefinition[];
  model: string;
  /** Text requests send this as max_tokens. Absent for media paths. */
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface ImageGenRequest {
  model: string;
  prompt: string;
  images?: { dataUrl: string }[];
  size?: string;
  outputFormat?: ImageOutputFormat;
  background?: ImageBackground;
  watermark?: boolean;
  promptMode?: ImagePromptMode;
  signal?: AbortSignal;
}

export interface ImageGenResult {
  mime: ImageMime;
  base64: string;
}

export interface VideoGenRequest {
  model: string;
  prompt: string;
  /** Frame images in order; roles come from `mode`. Reference mode → reference_image. */
  images?: { dataUrl: string }[];
  /** Reference mode only → reference_video. */
  videos?: { dataUrl: string }[];
  /** Reference mode only → reference_audio. */
  audios?: { dataUrl: string }[];
  mode?: VideoCreateMode;
  resolution?: VideoResolution;
  duration?: number;
  ratio?: VideoRatio;
  signal?: AbortSignal;
}

export interface VideoGenResult {
  mime: VideoMime;
  base64: string;
}

export interface SpeechGenRequest {
  text: string;
  speaker?: string;
  format?: SpeechFormat;
  sampleRate?: number;
  signal?: AbortSignal;
}

export interface SpeechGenResult {
  mime: AudioMime;
  base64: string;
}

export interface TranscribeRequest {
  audio: Uint8Array;
  format: "mp3" | "wav" | "ogg" | "raw";
  sampleRate?: number;
  signal?: AbortSignal;
}

export interface LlmProvider {
  chatStream(req: LlmChatRequest): AsyncIterable<LlmStreamChunk>;
  generateImage?(req: ImageGenRequest): Promise<ImageGenResult>;
  generateVideo?(req: VideoGenRequest): Promise<VideoGenResult>;
  generateSpeech?(req: SpeechGenRequest): Promise<SpeechGenResult>;
  transcribeAudio?(req: TranscribeRequest): Promise<string>;
}
