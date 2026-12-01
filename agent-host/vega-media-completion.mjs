// Vega accepts native media in JSON completions. Present a complete answer to
// the existing SDK stream consumer, without relying on Vega's SSE tool history.
export async function fetchVegaMediaCompletion(input, options, fetch) {
  const body = JSON.parse(options.body);
  delete body.stream_options;
  delete body.max_completion_tokens;
  // Vega counts input and output together; the SDK's value only budgets output.
  body.max_tokens = (body.max_tokens || 2000) + 8192;
  body.stream = false;
  body.thinking_enabled = false;
  body.reasoning_effort = 'none';
  const response = await fetch(input, { ...options, body: JSON.stringify(body) });
  if (!response.ok) return response;
  const { id, model, created, choices, usage } = await response.json();
  if (choices?.length !== 1 || !choices[0].message || !choices[0].finish_reason) {
    return Response.json({ error: { code: 'goal_media_completion_invalid', message: '多模态模型未返回完整核对结果。' } }, { status: 502 });
  }
  const { index, message, finish_reason } = choices[0];
  const chunk = (choices, usage) => 'data: ' + JSON.stringify({ id, model, created,
    object: 'chat.completion.chunk', choices, ...(usage ? { usage } : {}) }) + '\n\n';
  const content = [
    chunk([{ index, delta: { role: 'assistant', content: message.content }, finish_reason: null }]),
    chunk([{ index, delta: {}, finish_reason }]),
    ...(usage ? [chunk([], usage)] : []),
    'data: [DONE]\n\n',
  ];
  return new Response(content.join(''), { headers: { 'content-type': 'text/event-stream' } });
}
