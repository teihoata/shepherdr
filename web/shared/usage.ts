// Token usage as the service counts it (service/usage.ts) and the Usage view shows it (web/plugins/usage).
export type WindowName = '5h' | '24h' | '7d'
export interface Tokens { input: number; output: number; cacheWrite: number; cacheRead: number; total: number; replies: number }
export interface Named extends Tokens { name: string }
/** `moreSpaces`: how many spaces the list leaves out */
export interface UsageWindow extends Tokens { sessions: number; models: Named[]; spaces: Named[]; moreSpaces: number }
/** `at`: when the logs were last read; `host`: the machine they are on */
export interface Usage { at: number; host?: string | null; windows: Record<WindowName, UsageWindow> }
