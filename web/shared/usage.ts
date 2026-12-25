// Token usage and live provider quota as the service reads them (service/usage.ts) and the Usage view shows them
// (web/plugins/usage).
export type WindowName = '5h' | '24h' | '7d'
export interface Tokens { input: number; output: number; cacheWrite: number; cacheRead: number; total: number; replies: number }
export interface Named extends Tokens { name: string }
/** `moreSpaces`: how many spaces the list leaves out */
export interface UsageWindow extends Tokens { sessions: number; models: Named[]; spaces: Named[]; moreSpaces: number }
/** One live quota window: `usedPct` and `remainingPct` are 0..100; `resetsAt` is epoch milliseconds */
export interface QuotaWindow { label: string; usedPct: number; remainingPct: number; resetsAt?: number; detail?: string }
export type QuotaProvider = 'claude' | 'opencode' | 'gemini'
export type QuotaStatus = 'ok' | 'unavailable' | 'error'
/** `dashboardUrl`: where the provider shows its own usage page, when it has one */
export interface ProviderQuota { provider: QuotaProvider; label: string; status: QuotaStatus; windows: QuotaWindow[]; note?: string; dashboardUrl?: string }
/** `at`: when the logs were last read; `host`: the machine they are on; `quotas`: live quota read server-side for the
 *  providers signed in on this machine */
export interface Usage { at: number; host?: string | null; windows: Record<WindowName, UsageWindow>; quotas: ProviderQuota[] }
