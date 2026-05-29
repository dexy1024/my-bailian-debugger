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

export async function openAiCompatibleChatCompletion(params: {
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature: number;
  maxTokens: number;
  system: string;
  user: string;
}): Promise<string> {
  const url = `${params.baseUrl.replace(/\/$/, "")}/chat/completions`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: params.model,
      messages: [
        { role: "system", content: params.system },
        { role: "user", content: params.user },
      ],
      temperature: params.temperature,
      ...buildMaxTokensField(params.model, params.maxTokens),
    }),
  });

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
