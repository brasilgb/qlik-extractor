/**
 * Agendador de Tasks (correio.md módulo 3). Persistido no banco — `next_run_at`
 * fica salvo em `tasks`, então reiniciar o container não perde o agendamento
 * (correio.md §3, §6, §8-8). O lock entre instâncias usa
 * `select ... for update skip locked` do Postgres, então funciona mesmo com
 * mais de um processo de backend apontando para o mesmo banco.
 */
import { DateTime } from "luxon";
import { CronExpressionParser } from "cron-parser";
import {
  cleanupOldExecutions,
  createTaskExecution,
  listTaskJobs,
  listTasksChainedAfter,
  setTaskNextRun,
  updateTaskExecution,
  type Database,
  type DbClient,
  type Task
} from "./database.js";
import { JobExecutionRejectedError, runJob, type RunJobContext } from "./jobExecutor.js";

const TICK_INTERVAL_MS = 30_000;
// A limpeza roda bem menos vezes que o tick de agendamento — é só uma
// faxina de retenção, não precisa de granularidade de segundos.
const CLEANUP_INTERVAL_MS = 15 * 60_000;

/**
 * Calcula a próxima execução de uma Task a partir de `from` (pura — sem
 * efeitos colaterais, testável isoladamente). Devolve `null` quando a Task
 * não deve mais ser agendada (`manual`, tipo `datetime` já executado uma
 * vez, ou período encerrado por `ends_at`).
 */
export function computeNextRun(task: Task, from: Date): Date | null {
  const zone = task.timezone || "America/Sao_Paulo";
  const fromDt = DateTime.fromJSDate(from).setZone(zone);
  const startsAt = task.starts_at ? DateTime.fromJSDate(task.starts_at).setZone(zone) : null;
  const endsAt = task.ends_at ? DateTime.fromJSDate(task.ends_at).setZone(zone) : null;

  function withinBounds(candidate: DateTime | null): Date | null {
    if (!candidate || !candidate.isValid) return null;
    if (endsAt && candidate > endsAt) return null;
    return candidate.toJSDate();
  }

  switch (task.trigger_type) {
    case "manual":
      return null;

    case "datetime": {
      // Dispara uma única vez: se já rodou, não agenda de novo.
      if (task.last_run_at) return null;
      return withinBounds(startsAt ?? fromDt);
    }

    case "interval": {
      if (!task.interval_seconds || task.interval_seconds <= 0) return null;
      let candidate = startsAt ?? fromDt;
      // Avança em passos de `interval_seconds` até passar de `from`.
      while (candidate <= fromDt) {
        candidate = candidate.plus({ seconds: task.interval_seconds });
      }
      return withinBounds(candidate);
    }

    case "daily": {
      const timeOfDay = parseTimeOfDay(task.time_of_day);
      let candidate = fromDt.set({ ...timeOfDay, second: 0, millisecond: 0 });
      if (candidate <= fromDt) candidate = candidate.plus({ days: 1 });
      if (startsAt && candidate < startsAt) candidate = startsAt.set({ ...timeOfDay, second: 0, millisecond: 0 });
      return withinBounds(candidate);
    }

    case "weekly": {
      const days = (task.days_of_week ?? []).length > 0 ? task.days_of_week! : [fromDt.weekday % 7];
      const timeOfDay = parseTimeOfDay(task.time_of_day);
      let candidate: DateTime | null = null;
      for (let offset = 0; offset < 8; offset++) {
        const day = fromDt.plus({ days: offset }).set({ ...timeOfDay, second: 0, millisecond: 0 });
        const isoToCronWeekday = day.weekday % 7; // luxon: 1=mon..7=sun -> 0=sun..6=sat
        if (days.includes(isoToCronWeekday) && day > fromDt) {
          candidate = day;
          break;
        }
      }
      return withinBounds(candidate);
    }

    case "monthly": {
      const dayOfMonth = startsAt?.day ?? 1;
      const timeOfDay = parseTimeOfDay(task.time_of_day);
      let candidate = fromDt.set({ day: Math.min(dayOfMonth, fromDt.daysInMonth ?? 28), ...timeOfDay, second: 0, millisecond: 0 });
      if (candidate <= fromDt) {
        const nextMonth = fromDt.plus({ months: 1 });
        candidate = nextMonth.set({ day: Math.min(dayOfMonth, nextMonth.daysInMonth ?? 28), ...timeOfDay, second: 0, millisecond: 0 });
      }
      return withinBounds(candidate);
    }

    case "after_task":
      // Não entra no polling do scheduler — é disparada por
      // `runTaskExecution` ao final da Task-mãe (`after_task_id`).
      return null;

    case "cron": {
      if (!task.cron_expression) return null;
      try {
        const interval = CronExpressionParser.parse(task.cron_expression, { currentDate: fromDt.toJSDate(), tz: zone });
        return withinBounds(DateTime.fromJSDate(interval.next().toDate()).setZone(zone));
      } catch {
        return null;
      }
    }

    default:
      return null;
  }
}

function parseTimeOfDay(value: string | null): { hour: number; minute: number } {
  if (!value) return { hour: 0, minute: 0 };
  const [hour, minute] = value.split(":").map((part) => Number.parseInt(part, 10));
  return { hour: Number.isFinite(hour) ? hour : 0, minute: Number.isFinite(minute) ? minute : 0 };
}

export interface SchedulerContext extends RunJobContext {
  intervalMs?: number;
  /** Intervalo da limpeza de execuções antigas (ver `cleanupOldExecutions`). */
  cleanupIntervalMs?: number;
}

/**
 * Um tick do scheduler: reivindica (lock + `next_run_at = null`, dentro de
 * uma transação curta) as Tasks ativas vencidas, e então dispara cada uma
 * fora da transação — `runJob`/`createTaskExecution` abrem suas próprias
 * transações internas, que não podem ser aninhadas na daqui.
 */
export async function tick(ctx: SchedulerContext): Promise<void> {
  const claimed = await ctx.database.transaction(async (client: DbClient) => {
    const due = await client.query<Task>(
      `select * from tasks where status = 'active' and next_run_at is not null and next_run_at <= now() for update skip locked`
    );
    if (due.rows.length === 0) return [];
    const ids = due.rows.map((t) => t.id);
    await client.query(
      `update tasks set next_run_at = null, updated_at = now() where id = any($1)`,
      [ids]
    );
    return due.rows;
  });

  for (const task of claimed) {
    await runTaskExecution(ctx, task, "scheduled");
  }
}

/**
 * Dispara todos os Jobs associados a uma Task (sequencial ou paralelo,
 * respeitando a política de falhas) e registra a `task_executions`. Usada
 * tanto pelo tick do scheduler (`triggerType: "scheduled"`) quanto pela rota
 * `POST /api/tasks/:id/execute` (`triggerType: "manual"`) — mesmo serviço
 * interno, como o `runJob` já faz para execução avulsa de Job (correio.md
 * módulo 2). Só recalcula/grava `next_run_at` para disparos agendados —
 * um "Executar agora" manual não deve perturbar a agenda da Task.
 */
const MAX_CHAIN_DEPTH = 20;

export async function runTaskExecution(
  ctx: SchedulerContext,
  task: Task,
  triggerType: "manual" | "scheduled",
  chainDepth = 0
): Promise<void> {
  const jobs = await listTaskJobs(ctx.database, task.id);
  const execution = await createTaskExecution(ctx.database, {
    task_id: task.id,
    trigger_type: triggerType,
    scheduled_at: triggerType === "scheduled" ? task.next_run_at ?? new Date() : null,
    total_jobs: jobs.length
  });

  let completed = 0;
  let failed = 0;
  let stopped = false;

  const runOne = async (jobId: number) => {
    if (stopped) return;
    try {
      await runJob(ctx, jobId, { triggerType: "scheduled", taskExecutionId: execution.id, startedBy: null });
      completed += 1;
    } catch (error) {
      failed += 1;
      if (!(error instanceof JobExecutionRejectedError) && task.failure_policy === "stop_on_error") {
        stopped = true;
      }
    }
  };

  if (task.execution_mode === "parallel") {
    await Promise.all(jobs.map((j) => runOne(j.job_id)));
  } else {
    for (const job of jobs) {
      if (stopped) break;
      await runOne(job.job_id);
    }
  }

  const finalStatus = failed === 0 ? "success" : completed > 0 ? "partial_success" : "failed";
  await updateTaskExecution(ctx.database, execution.id, {
    status: finalStatus,
    finished_at: new Date(),
    completed_jobs: completed,
    failed_jobs: failed,
    message: `${completed} concluído(s), ${failed} com erro, de ${jobs.length} Job(s).`
  });

  if (triggerType === "scheduled") {
    const nextRun = computeNextRun(task, new Date());
    await setTaskNextRun(ctx.database, task.id, nextRun, { at: new Date(), status: finalStatus });
  } else {
    // "Executar agora" manual: só registra o resultado, não mexe em next_run_at.
    await setTaskNextRun(ctx.database, task.id, task.next_run_at, { at: new Date(), status: finalStatus });
  }

  await triggerChainedTasks(ctx, task, finalStatus, chainDepth);
}

/**
 * Dispara as Tasks encadeadas (`trigger_type: "after_task"`,
 * `after_task_id` apontando para `parentTask`) assim que a Task-mãe
 * termina. Por padrão só encadeia quando a Task-mãe teve sucesso (total ou
 * parcial); a Task filha pode optar por `run_on_parent_failure` para
 * disparar mesmo com a mãe falha. `chainDepth` limita o tamanho da corrente
 * para não travar o processo caso alguém monte um ciclo (A após B após A).
 */
async function triggerChainedTasks(
  ctx: SchedulerContext,
  parentTask: Task,
  parentStatus: "success" | "partial_success" | "failed",
  chainDepth: number
): Promise<void> {
  if (chainDepth >= MAX_CHAIN_DEPTH) return;
  const children = await listTasksChainedAfter(ctx.database, parentTask.id);
  for (const child of children) {
    if (parentStatus === "failed" && !child.run_on_parent_failure) continue;
    await runTaskExecution(ctx, child, "scheduled", chainDepth + 1);
  }
}

export interface SchedulerHandle {
  stop(): void;
}

/**
 * Inicia o loop do scheduler (chamado uma vez em `index.ts`, depois de
 * `migrate()`). Devolve um `stop()` para desligamento limpo (usado em testes
 * e no shutdown do processo).
 */
export function startScheduler(ctx: SchedulerContext): SchedulerHandle {
  const interval = setInterval(() => {
    tick(ctx).catch((error) => {
      // eslint-disable-next-line no-console
      console.error("Erro no tick do scheduler:", error);
    });
  }, ctx.intervalMs ?? TICK_INTERVAL_MS);
  // Não impede o processo de encerrar sozinho (ex.: em testes) enquanto o
  // interval está pendente.
  interval.unref?.();

  // Retenção de 48h do histórico de execuções (Job e Task) — roda uma vez ao
  // subir o processo e depois a cada CLEANUP_INTERVAL_MS.
  const runCleanup = () => {
    cleanupOldExecutions(ctx.database).catch((error) => {
      // eslint-disable-next-line no-console
      console.error("Erro na limpeza de execuções antigas:", error);
    });
  };
  runCleanup();
  const cleanupInterval = setInterval(runCleanup, ctx.cleanupIntervalMs ?? CLEANUP_INTERVAL_MS);
  cleanupInterval.unref?.();

  return {
    stop: () => {
      clearInterval(interval);
      clearInterval(cleanupInterval);
    }
  };
}
