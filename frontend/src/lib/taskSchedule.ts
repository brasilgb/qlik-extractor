import type { Task } from "@/api";

/**
 * Rótulo genérico de cada tipo de disparo — usado nos seletores de
 * "Tipo de disparo" (TaskEditPage), onde ainda não há um valor configurado
 * para mostrar.
 */
export const taskTriggerLabels: Record<Task["trigger_type"], string> = {
  manual: "Manual",
  datetime: "Data e hora específica",
  interval: "Repetir a cada X minutos",
  daily: "Diário",
  weekly: "Semanal",
  monthly: "Mensal",
  cron: "Expressão cron",
  after_task: "Após outra Task"
};

/**
 * Descrição da agenda de uma Task já configurada — troca o "X" genérico de
 * `taskTriggerLabels` pelo valor real (ex.: "Repetir a cada 30 minutos" ou
 * "Após: Carga diária das vendas"), usada nas listagens (TasksPage,
 * Dashboard). `taskNameById` é opcional — sem ele, `after_task` cai de volta
 * no rótulo genérico "Após outra Task".
 */
export function describeTaskSchedule(
  task: Pick<Task, "trigger_type" | "interval_seconds" | "after_task_id">,
  taskNameById?: Map<number, string>
): string {
  if (task.trigger_type === "interval" && task.interval_seconds) {
    const minutes = Math.round(task.interval_seconds / 60);
    return `Repetir a cada ${minutes} minuto${minutes === 1 ? "" : "s"}`;
  }
  if (task.trigger_type === "after_task" && task.after_task_id) {
    const parentName = taskNameById?.get(task.after_task_id);
    return parentName ? `Após: ${parentName}` : taskTriggerLabels.after_task;
  }
  return taskTriggerLabels[task.trigger_type];
}
