import type { ChatCompletionRequest, ChatCompletionResponse, ProviderCapabilities } from "./types";

export abstract class LLMProvider {
  abstract readonly name: string;
  /** Capacidades declaradas pelo adapter (P3.2.2). Ausente = somente texto livre. `declare`: não emite código. */
  declare readonly capabilities?: ProviderCapabilities;

  abstract chatCompletion(req: ChatCompletionRequest): Promise<ChatCompletionResponse>;
}
