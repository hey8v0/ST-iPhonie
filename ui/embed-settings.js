// Shared labels for the engine card and Story's independent embedding connection.
export const embedLimitFields = [
  ['maxTokens', '单条 Token 上限'],
  ['maxBatch', '每批最多条数'],
  ['totalTokens', '每批 Token 上限'],
  ['dimensions', '预期返回维度'],
];
export const embedFormatChoices = [['', '自动'], ['array', '数组'], ['string', '单条字符串']];
export const embedProtocolChoices = [['', 'OpenAI 兼容'], ['ollama', 'Ollama 原生']];
