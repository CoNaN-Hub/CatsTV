// Standalone distribution uses the original Simplified Chinese source strings.
import { shallowRef } from 'vue'
export const locale = shallowRef<string>('zh-CN')
export function markMessages<T>(v: T): T { return v }
type Message = { id: string; values?: Record<string, unknown> }
export function msg(parts: TemplateStringsArray, ...args: unknown[]): Message {
  return { id: parts.map((s, i) => s + (i < args.length ? '{'+i+'}' : '')).join(''), values: { ...args } }
}
export function translate(message: string | Message, values?: Record<string, unknown>): string {
  const text = typeof message === 'string' ? message : message.id
  const args = values ?? (typeof message === 'string' ? undefined : message.values)
  return args ? text.replace(/\{(\w+)\}/g,(term, key) => Object.hasOwn(args,key) ? String(args[key]) : term) : text
}
export function t(parts: TemplateStringsArray, ...args: unknown[]): string {
  return String.raw({raw:parts}, ...args)
}
