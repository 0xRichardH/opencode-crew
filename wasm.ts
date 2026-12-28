import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Row } from './gui/row.ts'

type Pair = { lead: string; owner: string }
export type Config = {
  lead: string
  coordinator: string
  checkin: string
  default_lead: string
  default_coordinator: string
  pairs: Pair[]
}
export type Choices = { lead: string; coordinator: string }
export type CatalogEntry = { model: string; variants: string[] }
type CatalogOutput = { ok: boolean; entries: CatalogEntry[]; error: string | null }
export type SaveResult = {
  ok: boolean
  error: string | null
  lead: string | null
  coordinator: string | null
}
export type ResolveResult = {
  ok: boolean
  error: string | null
  lead: string | null
  coordinator: string | null
  explicit_coordinator: boolean
}
export type RawRow = {
  id: string
  available: boolean
  title: string | null
  directory: string
  agent: string | null
  outcome: string | null
  forms: number | null
  active: boolean
  updated: number
  children: RawRow[] | null
}
type BoardOutput = { ok: boolean; roots: Row[]; error: string | null }
type Board = { roots: Row[] }
type ModelSave = {
  lead: string | null
  coordinator: string | null
  expected: Choices | null
  current: Choices
  models: unknown
}
type HookInput = {
  agent: string
  tool: string
  status: string
  codemode: boolean
  output_session_id: string | null
}
type HookOutput = { accept: boolean; owner: string }
type AcceptInput = {
  agent: string
  session_agent: string | null
  has_parent: boolean
  has_fork: boolean
}

type JsonCall = (inPtr: number, inLen: number, outPtr: number, outLen: number) => bigint
type BytesCall = (inPtr: number, inLen: number) => number
type OutCall = (outPtr: number, outLen: number) => bigint
type Exports = {
  memory: WebAssembly.Memory
  blood_alloc: (size: number, align: number) => number
  blood_free: (ptr: number, size: number) => void
  __wasm_call_ctors?: () => void
  crew_config: OutCall
  crew_choices: JsonCall
  crew_catalog: JsonCall
  crew_validate_models: JsonCall
  crew_resolve_roles: JsonCall
  crew_valid_session_id: BytesCall
  crew_board: JsonCall
  crew_dispatch_hook: JsonCall
  crew_dispatch_accept: BytesCall
  crew_dispatch_key: JsonCall
  crew_dispatch_prefix: JsonCall
  crew_decide: JsonCall
  crew_valid_stored_decision: BytesCall
  crew_match_choice: JsonCall
}

const requiredExports = [
  'blood_alloc',
  'blood_free',
  'crew_config',
  'crew_choices',
  'crew_catalog',
  'crew_validate_models',
  'crew_resolve_roles',
  'crew_valid_session_id',
  'crew_board',
  'crew_dispatch_hook',
  'crew_dispatch_accept',
  'crew_dispatch_key',
  'crew_dispatch_prefix',
  'crew_decide',
  'crew_valid_stored_decision',
  'crew_match_choice',
] as const

function loadWasm(): Exports {
  const exports = new WebAssembly.Instance(
    new WebAssembly.Module(
      readFileSync(fileURLToPath(new URL('./wasm/crew.wasm', import.meta.url))),
    ),
    {},
  ).exports as Record<string, unknown>
  if (!(exports.memory instanceof WebAssembly.Memory)) {
    throw new Error('Crew WASM missing memory export')
  }
  for (const name of requiredExports) {
    if (typeof exports[name] !== 'function') {
      throw new Error(`Crew WASM missing required export: ${name}`)
    }
  }
  const typed = exports as unknown as Exports
  typed.__wasm_call_ctors?.()
  return typed
}

const wasm = loadWasm()
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const u64Max = 18446744073709551615n

function alloc(size: number) {
  const ptr = wasm.blood_alloc(size, 16) >>> 0
  if (!ptr) throw new Error('Crew WASM allocation failed')
  return ptr
}

function writeBytes(bytes: Uint8Array) {
  const size = Math.max(bytes.byteLength, 1)
  const ptr = alloc(size)
  if (bytes.byteLength) new Uint8Array(wasm.memory.buffer, ptr, bytes.byteLength).set(bytes)
  return { ptr, size }
}

function readOutput(ptr: number, written: bigint) {
  return decoder.decode(new Uint8Array(wasm.memory.buffer, ptr, Number(written)).slice())
}

function readWithGrowth(call: (outPtr: number, outLen: number) => bigint): string {
  let cap = 65536
  for (;;) {
    const out = alloc(cap)
    try {
      const written = call(out, cap)
      if (written === u64Max) {
        cap *= 2
        if (cap > 64 * 1024 * 1024) throw new Error('Crew WASM output too large')
        continue
      }
      return readOutput(out, written)
    } finally {
      wasm.blood_free(out, cap)
    }
  }
}

function invoke(fn: JsonCall, bytes: Uint8Array): string {
  const input = writeBytes(bytes)
  try {
    return readWithGrowth((out, cap) => fn(input.ptr, bytes.byteLength, out, cap))
  } finally {
    wasm.blood_free(input.ptr, input.size)
  }
}

function invokeOut(fn: OutCall): string {
  return readWithGrowth((out, cap) => fn(out, cap))
}

function invokeBool(fn: BytesCall, bytes: Uint8Array): boolean {
  const input = writeBytes(bytes)
  try {
    return fn(input.ptr, bytes.byteLength) === 1
  } finally {
    wasm.blood_free(input.ptr, input.size)
  }
}

function encodeJson(value: unknown) {
  return encoder.encode(JSON.stringify(value))
}

function callJson<T>(fn: JsonCall, value: unknown): T {
  return JSON.parse(invoke(fn, encodeJson(value))) as T
}

function sanitizeModels(models: unknown): unknown[] {
  if (!Array.isArray(models)) return []
  const cleaned: unknown[] = []
  for (const item of models) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (
      typeof record.providerID !== 'string' ||
      typeof record.id !== 'string' ||
      typeof record.enabled !== 'boolean'
    ) {
      continue
    }
    const variants = Array.isArray(record.variants)
      ? record.variants
          .filter(
            (variant): variant is { id: string } =>
              Boolean(variant) && typeof variant === 'object' && typeof (variant as Record<string, unknown>).id === 'string',
          )
          .map((variant) => ({ id: variant.id }))
      : null
    cleaned.push({
      providerID: record.providerID,
      id: record.id,
      enabled: record.enabled,
      type: typeof record.type === 'string' ? record.type : null,
      variants,
    })
  }
  return cleaned
}

export const config = JSON.parse(invokeOut(wasm.crew_config)) as Config

export function readChoices(stored: unknown): Choices {
  return callJson<Choices>(wasm.crew_choices, stored ?? null)
}

export function catalog(models: unknown): CatalogEntry[] {
  const result = callJson<CatalogOutput>(wasm.crew_catalog, sanitizeModels(models))
  if (!result.ok) console.warn('Crew catalog decode failed', result.error)
  return result.entries
}

export function validateModels(input: ModelSave): SaveResult {
  return callJson<SaveResult>(wasm.crew_validate_models, {
    ...input,
    models: sanitizeModels(input.models),
  })
}

export function resolveRoles(choices: Choices, models: unknown): ResolveResult {
  const result = callJson<ResolveResult>(wasm.crew_resolve_roles, {
    choices,
    models: sanitizeModels(models),
  })
  if (!result.ok) console.warn('Crew role resolution decode failed', result.error)
  return result
}

export function validSessionId(id: string): boolean {
  return invokeBool(wasm.crew_valid_session_id, encoder.encode(id))
}

export function board(roots: RawRow[]): Board {
  const result = callJson<BoardOutput>(wasm.crew_board, { roots })
  if (!result.ok) console.warn('Crew board decode failed', result.error)
  return { roots: result.roots }
}

export function dispatchHook(input: HookInput): HookOutput {
  return callJson<HookOutput>(wasm.crew_dispatch_hook, input)
}

export function dispatchAccept(input: AcceptInput): boolean {
  return invokeBool(wasm.crew_dispatch_accept, encodeJson(input))
}

export function dispatchKey(lead: string, owner: string): string {
  return invoke(wasm.crew_dispatch_key, encodeJson({ lead, owner }))
}

export function dispatchPrefix(lead: string): string {
  return invoke(wasm.crew_dispatch_prefix, encodeJson({ lead }))
}

export function validStoredDecision(key: string, value: unknown): boolean {
  return invokeBool(wasm.crew_valid_stored_decision, encodeJson({ key, value }))
}

export function matchChoice(text: string, choices: string[]): number | null {
  return callJson(wasm.crew_match_choice, { text, choices })
}

export function decide(
  stage: string,
  revision: number,
  action: string,
  expected: number,
  choices: string[],
  choice: number | null,
  delivery: string | null,
): 'review' | 'inbox' | 'answered' | 'handled' | 'retry' | 'reject' {
  if (choice !== null && !Number.isSafeInteger(choice)) return 'reject'
  return callJson(wasm.crew_decide, { stage, revision, action, expected, choices, choice, delivery })
}
