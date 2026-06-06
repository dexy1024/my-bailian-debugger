import { getLlmRequestTimeoutMs } from "@/app/lib/llm-env";

type ChatChoiceMessage = {
  message?: { content?: string };
  delta?: { content?: string };
};

type CompatibleChatResponse = {
  choices?: ChatChoiceMessage[];
  error?: { message?: string };
};

/** gpt-5 / o 系列等新模型用 max_completion_tokens，旧模型用 max_tokens */
export function usesMaxCompletionTokens(model: string): boolean {
  const m = model.trim().toLowerCase();
  return /^(gpt-5|o\d|gpt-4\.1|gpt-4o)/.test(m);
}

function buildMaxTokensField(model: string, maxTokens: number): Record<string, number> {
  if (usesMaxCompletionTokens(model)) {
    return { max_completion_tokens: maxTokens };
  }
  return { max_tokens: maxTokens };
}

function assertMessageText(label: string, value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(
      `${label} 须为非空字符串（当前为 ${value === null ? "null" : typeof value}）`
    );
  }
  return value;
}

function isAbortError(e: unknown): boolean {
  return e instanceof DOMException
    ? e.name === "AbortError"
    : e instanceof Error && e.name === "AbortError";
}

function linkAbortSignal(target: AbortController, source?: AbortSignal): void {
  if (!source) return;
  if (source.aborted) {
    target.abort();
    return;
  }
  source.addEventListener("abort", () => target.abort(), { once: true });
}

export async function openAiCompatibleChatCompletion(params: {
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature: number;
  maxTokens: number;
  system: string;
  user: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<string> {
  const system = assertMessageText("system prompt", params.system);
  const user = assertMessageText("user prompt", params.user);
  const timeoutMs =
    params.timeoutMs !== undefined && Number.isFinite(params.timeoutMs) && params.timeoutMs > 0
      ? Math.floor(params.timeoutMs)
      : getLlmRequestTimeoutMs();

  const url = `${params.baseUrl.replace(/\/$/, "")}/chat/completions`;
  const controller = new AbortController();
  linkAbortSignal(controller, params.signal);
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let resp: Response;
  try {
    resp = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: params.model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        temperature: params.temperature,
        ...buildMaxTokensField(params.model, params.maxTokens),
      }),
      signal: controller.signal,
    });
  } catch (e) {
    if (isAbortError(e)) {
      if (params.signal?.aborted) throw e;
      throw new Error(`LLM 请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }

  const data = (await resp.json()) as CompatibleChatResponse;
  if (!resp.ok) {
    const msg =
      typeof data?.error?.message === "string" ? data.error.message : `HTTP ${resp.status}`;
    throw new Error(msg);
  }

  const content =
    data.choices?.[0]?.message?.content ?? data.choices?.[0]?.delta?.content ?? "";
  if (typeof content !== "string") throw new Error("模型返回无文本");
  const text = content.trim();
  if (!text) throw new Error("模型返回为空");
  return text;
}
