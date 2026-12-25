export const providers = {
  deepseek: {
    label: 'DeepSeek · Chat',
    endpoint: 'https://api.deepseek.com/chat/completions',
    model: 'deepseek-chat',
  },
  qwen: {
    label: '千问 · Responses',
    endpoint: 'https://maas.qianwenaiapi.com/compatible-mode/v1/responses',
    model: 'qwen-plus',
  },
  qwen_agent: {
    label: '千问 · Agents API',
    endpoint: 'https://maas.qianwenaiapi.com/compatible-mode/v1/agents/sessions',
    model: 'qwen3.7-plus',
  },
  openai_compat: { label: 'OpenAI 兼容 · Chat', endpoint: 'https://api.openai.com/v1', model: '' },
}
export type Provider = keyof typeof providers
