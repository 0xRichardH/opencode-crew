import type { Plugin } from '@opencode/plugin'

const unaccepted = new Set(['SessionNotFoundError', 'ConflictError', 'InvalidRequestError'])

export async function deliver(
  ctx: Plugin.Context,
  sessionID: string,
  origin: string,
  prompt: { id: string; text: string },
): Promise<'delivered' | 'failed' | 'uncertain'> {
  try {
    const admitted = await ctx.session.prompt({
      ...prompt,
      sessionID,
      delivery: 'queue',
      metadata: { sessionOrigin: { sessionID: origin } },
    })
    return admitted.id === prompt.id &&
      admitted.sessionID === sessionID &&
      admitted.type === 'user' &&
      admitted.delivery === 'queue' &&
      admitted.payload.text === prompt.text
      ? 'delivered'
      : 'uncertain'
  } catch (error) {
    const tag =
      typeof error === 'object' && error !== null && '_tag' in error && typeof error._tag === 'string'
        ? error._tag
        : ''
    return unaccepted.has(tag) ? 'failed' : 'uncertain'
  }
}
