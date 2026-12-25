import type { Turn } from '..'
import { toolSpecsFor } from '../../core/tools/schema'

// The immutable game contract is always the prefix. Never spread a server's
// raw object into the provider's function envelope or accept alternate names.
export function apiFunctions(turn?: Turn) {
  const toolSpecs = toolSpecsFor(
    !turn || (turn.autoWait === true && turn.api?.template?.provider !== 'qwen_agent'),
  )
  const extras = turn?.api?.extras?.filter((t) => /^mcp_[A-Za-z0-9-]+_[A-Za-z0-9_-]+$/.test(t.name)) ?? []
  return [...toolSpecs, ...extras].map(({ name, description, inputSchema }) => ({
    name,
    description,
    parameters: inputSchema,
  }))
}

// Some tools report a partial/failed business operation without throwing.
// A later tool in the same batch must still leave control with the model.
export function batchSuccess(value: unknown) {
  if (!value || typeof value !== 'object') return true
  const result = value as Record<string, unknown>
  if (
    result.error ||
    result.error_code ||
    result.available === false ||
    result.ok === false ||
    result.success === false ||
    result.executed === false ||
    result.executed === 'unknown'
  )
    return false
  if (['error', 'failed', 'interrupted', 'moving', 'timeout', 'stopped'].includes(String(result.status)))
    return false
  if (result.status === 'partial' && !('acted' in result)) return false
  return !result.plan_id || result.completed_steps === result.total_steps
}

export const visionFailure = '模型未接受图片输入，请检查角色的原生视觉设置或选用识图 MCP'
export const unsupportedImage = JSON.stringify({ available: false, reason: visionFailure })
export function rejectsMedia(status: number, reason: string) {
  return (
    status === 415 ||
    ([400, 422].includes(status) &&
      /image|图片|视觉|多模态|vision|multimodal|(?:output|content).{0,80}(?:string|array|字符串|数组)/i.test(
        reason,
      ))
  )
}
