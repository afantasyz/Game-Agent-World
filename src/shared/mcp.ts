import { z } from 'zod'

// These settings belong to the desktop owner, never to a model's arguments.
export const serverId = z.string().regex(/^[A-Za-z0-9-]{1,24}$/)
const line = z
  .string()
  .max(4096)
  .refine((s) => !/[\r\n\0]/.test(s))
const tool = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/)
const field = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const vision = z
  .strictObject({
    tool,
    field,
    format: z.enum(['data_uri', 'base64']),
    promptField: field.optional(),
  })
  .refine((v) => v.field !== v.promptField)
const endpoint = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .refine((address) => {
    try {
      const u = new URL(address)
      return (
        !u.username &&
        !u.password &&
        !u.hash &&
        !u.search &&
        (u.protocol === 'https:' ||
          (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))
      )
    } catch {
      return false
    }
  })
const base = {
  id: serverId,
  name: z.string().trim().min(1).max(48),
  enabled: z.boolean(),
  vision: vision.optional(),
}
// This value is public configuration. Flags and their values belong only in
// the separately encrypted argv, never in an unparsed command line.
export const executable = line.refine(
  (s) =>
    s.trim() === s &&
    !/["<>|]/.test(s) &&
    !/\s--?\S/.test(s) &&
    (/^[\w.+-]+$/.test(s) || /^(?:[A-Za-z]:[\\/]|\/(?!\/)).+/.test(s)),
)
export const serverConfig = z.discriminatedUnion('transport', [
  z.strictObject({
    ...base,
    transport: z.literal('stdio'),
    command: executable,
  }),
  z.strictObject({ ...base, transport: z.literal('http'), url: endpoint }),
])
const headerName = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,100}$/)
  .refine(
    (k) =>
      !/^(host|connection|upgrade|content-.*|accept|mcp-.*|origin|transfer-encoding|proxy-.*|cookie|set-cookie|expect|te|trailer)$/i.test(
        k,
      ),
  )
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/)
const dict = (name: z.ZodString) =>
  z.record(name, line).refine((d) => {
    const keys = Object.keys(d)
    return (
      keys.length <= 40 &&
      new Set(keys.map((k) => k.toLowerCase())).size === keys.length &&
      !keys.some((k) => Object.hasOwn(Object.prototype, k))
    )
  })
export const serverSecrets = z
  .strictObject({
    args: z.array(line).max(64).optional(),
    env: dict(envName).optional(),
    headers: dict(headerName).optional(),
    token: line.optional(),
  })
  .refine((s) => !s.token || !Object.keys(s.headers ?? {}).some((k) => k.toLowerCase() === 'authorization'))
export const mcpDraft = z
  .strictObject({
    config: serverConfig,
    // omitted: reuse only for an unchanged endpoint. {} means explicitly clear.
    secrets: serverSecrets.optional(),
  })
  .refine(
    ({ config, secrets: s }) =>
      !s ||
      (JSON.stringify(s).length <= 65536 &&
        (config.transport === 'stdio' ? !s.headers && !s.token : !s.env && !s.args)),
  )
export type McpConfig = z.infer<typeof serverConfig>
export type McpSecrets = z.infer<typeof serverSecrets>
export type McpDraft = z.infer<typeof mcpDraft>
export type McpListing = McpConfig & { hasSecrets: boolean }
export type McpConnection = { config: McpConfig; secrets: McpSecrets }
export type ExtraTool = { name: string; description: string; inputSchema: Record<string, unknown> }
