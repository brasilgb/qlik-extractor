/**
 * Cores semânticas de status (sucesso/alerta/erro/info/neutro) para usar como
 * `className` de <Badge>. O Badge do shadcn só tem 4 variantes (default,
 * secondary, destructive, outline) — nenhuma delas cobre "válido em verde" ou
 * "aguardando em âmbar", então aplicamos a cor certa por cima.
 */
export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral";

const toneClasses: Record<StatusTone, string> = {
  success: "border-transparent bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-400",
  warning: "border-transparent bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-400",
  danger: "border-transparent bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-400",
  info: "border-transparent bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-400",
  neutral: "border-transparent bg-muted text-muted-foreground"
};

export function statusBadgeClass(tone: StatusTone): string {
  return toneClasses[tone];
}

export const reportStatusTone: Record<string, StatusTone> = {
  draft: "neutral",
  mapping: "warning",
  valid: "success",
  published: "info",
  disabled: "danger"
};

export const jobStatusTone: Record<string, StatusTone> = {
  active: "success",
  inactive: "neutral"
};

export const taskStatusTone: Record<string, StatusTone> = {
  active: "success",
  paused: "warning",
  inactive: "neutral"
};

export const executionStatusTone: Record<string, StatusTone> = {
  pending: "neutral",
  queued: "neutral",
  running: "info",
  success: "success",
  partial_success: "warning",
  failed: "danger",
  cancelled: "neutral",
  timeout: "danger",
  skipped: "neutral"
};

export const tagStatusTone: Record<string, StatusTone> = {
  pending: "warning",
  configured: "success",
  invalid: "danger",
  stale: "neutral"
};
