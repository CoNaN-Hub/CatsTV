// Astra's Chat Completions endpoint rejects tool calls at every supported effort.
export function agentApi(api, baseUrl, model) {
  if (api === 'openai-completions' && /^gpt-6\.3-astra(?:-\d{4}-\d{2}-\d{2})?$/.test(model) &&
      /^https:\/\/api\.openai\.com(?:\/v1)?\/?$/i.test(baseUrl)) return 'openai-responses';
  return api;
}
