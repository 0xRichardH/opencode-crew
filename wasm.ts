import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Row } from './gui/row'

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
export type SaveResult = {
  ok: boolean
  error: string | null
  lead: string | null
  coordinator: string | null
}
export type RawRow = {
  id: string
  available: boolean
  title: string | null
  directory: string
  agent: string | null
  outcome: string | null
  forms: number | null
  children: RawRow[] | null
}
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
type CoordinatorChoice = { explicit: boolean; source: string }

type JsonCall = (inPtr: number, inLen: number, outPtr: number, outLen: number) => bigint
type BytesCall = (inPtr: number, inLen: number) => number
type OutCall = (outPtr: number, outLen: number) => bigint
type Exports = {
  memory: WebAssembly.Memory
  blood_alloc: (size: number, align: number) => number
  blood_free: (ptr: number, size: number) => void
  __wasm_call_ctors?: () => void
  crew_config: OutCall
} & Record<string, unknown>

const wasm = new WebAssembly.Instance(
  new WebAssembly.Module(
    readFileSync(fileURLToPath(new URL('./wasm/crew.wasm', import.meta.url))),
  ),
  {},
).exports as unknown as Exports
wasm.__wasm_call_ctors?.()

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

function invoke(name: string, bytes: Uint8Array): string {
  const fn = wasm[name] as JsonCall
  const input = writeBytes(bytes)
  try {
    let cap = 65536
    for (;;) {
      const out = alloc(cap)
      try {
        const written = fn(input.ptr, bytes.byteLength, out, cap)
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
  } finally {
    wasm.blood_free(input.ptr, input.size)
  }
}

function invokeOut(name: string): string {
  const fn = wasm[name] as OutCall
  let cap = 65536
  for (;;) {
    const out = alloc(cap)
    try {
      const written = fn(out, cap)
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

function invokeBool(name: string, bytes: Uint8Array): boolean {
  const fn = wasm[name] as BytesCall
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

function callJson<T>(name: string, value: unknown): T {
  return JSON.parse(invoke(name, encodeJson(value))) as T
}

export const config = JSON.parse(invokeOut('crew_config')) as Config

export function readChoices(stored: unknown): Choices {
  return callJson<Choices>('crew_choices', stored ?? null)
}

export function catalog(models: unknown): CatalogEntry[] {
  return callJson<CatalogEntry[]>('crew_catalog', models ?? [])
}

export function validateModels(input: ModelSave): SaveResult {
  return callJson<SaveResult>('crew_validate_models', input)
}

export function coordinatorChoice(choice: string): CoordinatorChoice {
  return JSON.parse(invoke('crew_coordinator', encoder.encode(choice))) as CoordinatorChoice
}

export function validSessionId(id: string): boolean {
  return invokeBool('crew_valid_session_id', encoder.encode(id))
}

export function board(roots: RawRow[]): Board {
  return callJson<Board>('crew_board', { roots })
}

export function dispatchHook(input: HookInput): HookOutput {
  return callJson<HookOutput>('crew_dispatch_hook', input)
}

export function dispatchAccept(input: AcceptInput): boolean {
  return invokeBool('crew_dispatch_accept', encodeJson(input))
}

export function dispatchKey(lead: string, owner: string): string {
  return invoke('crew_dispatch_key', encoder.encode(JSON.stringify({ lead, owner })))
}

export function dispatchPrefix(lead: string): string {
  return invoke('crew_dispatch_prefix', encoder.encode(JSON.stringify({ lead })))
}
