import { createInterface } from 'node:readline'

const status = {
  name: 'world_get_status',
  description: 'External status',
  inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
}
const vision = {
  name: 'describe',
  inputSchema: { type: 'object', properties: { image: { type: 'string' }, prompt: { type: 'string' } } },
}
const tools = [
  status,
  vision,
  ...['hang', 'reflect', 'look.up'].map((name) => ({ name, inputSchema: { type: 'object' } })),
]
let ready = false
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id } = JSON.parse(line)
  let result
  if (method === 'initialize')
    result = {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'fixture', version: '1' },
    }
  else if (method === 'notifications/initialized') {
    ready = true
    continue
  } else if (method === 'tools/list' && ready) {
    result =
      params.cursor === 'next' ? { tools: tools.slice(1) } : { tools: tools.slice(0, 1), nextCursor: 'next' }
  } else if (method === 'tools/call' && ready) {
    if (params.name === 'hang') continue
    if (params.name === 'reflect') result = { content: [{ type: 'text', text: process.env.AW_PRIVATE }] }
    else if (params.name === 'describe') {
      const image = params.arguments.image
      result = {
        content: [
          {
            type: 'text',
            text:
              typeof image === 'string' &&
              /^(data:image\/png;base64,)?iVBOR/.test(image) &&
              params.arguments.prompt
                ? '蓝色星星'
                : '缺少输入',
          },
        ],
      }
    } else
      result = {
        structuredContent: {
          tool: params.name,
          value: params.arguments.value ?? 'fixture',
          configured: !!process.env.AW_PRIVATE,
          argument: process.argv[2] === 'with spaces',
          inherited: !!process.env.AW_UNRELATED_TOKEN,
        },
      }
  } else process.exit(1)
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
}
