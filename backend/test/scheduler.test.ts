import { describe, expect, it } from "vitest";
import { computeNextRun } from "../src/scheduler.js";
import type { Task } from "../src/database.js";

function baseTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 1,
    name: "Task de teste",
    description: null,
    status: "active",
    trigger_type: "manual",
    timezone: "America/Sao_Paulo",
    starts_at: null,
    ends_at: null,
    interval_seconds: null,
    days_of_week: null,
    time_of_day: null,
    cron_expression: null,
    execution_mode: "sequential",
    failure_policy: "stop_on_error",
    after_task_id: null,
    run_on_parent_failure: false,
    next_run_at: null,
    last_run_at: null,
    last_run_status: null,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides
  };
}

describe("computeNextRun", () => {
  it("Task manual nunca é agendada automaticamente", () => {
    expect(computeNextRun(baseTask({ trigger_type: "manual" }), new Date())).toBeNull();
  });

  it("Task datetime dispara uma vez e depois para de agendar", () => {
    const startsAt = new Date("2026-08-20T10:00:00-03:00");
    const task = baseTask({ trigger_type: "datetime", starts_at: startsAt });
    expect(computeNextRun(task, new Date("2026-08-18T00:00:00-03:00"))).toEqual(startsAt);

    const alreadyRan = baseTask({ trigger_type: "datetime", starts_at: startsAt, last_run_at: new Date() });
    expect(computeNextRun(alreadyRan, new Date("2026-08-21T00:00:00-03:00"))).toBeNull();
  });

  it("Task interval avança em passos fixos a partir de 'from'", () => {
    const task = baseTask({ trigger_type: "interval", interval_seconds: 3600 });
    const from = new Date("2026-08-18T10:00:00-03:00");
    const next = computeNextRun(task, from);
    expect(next).toEqual(new Date("2026-08-18T11:00:00-03:00"));
  });

  it("Task interval respeita ends_at (retorna null quando expira)", () => {
    const task = baseTask({
      trigger_type: "interval",
      interval_seconds: 3600,
      ends_at: new Date("2026-08-18T10:30:00-03:00")
    });
    expect(computeNextRun(task, new Date("2026-08-18T10:00:00-03:00"))).toBeNull();
  });

  it("Task daily agenda para o próximo horário configurado", () => {
    const task = baseTask({ trigger_type: "daily", time_of_day: "08:00:00" });
    const from = new Date("2026-08-18T10:00:00-03:00"); // já passou das 08:00
    const next = computeNextRun(task, from);
    expect(next).toEqual(new Date("2026-08-19T08:00:00-03:00"));
  });

  it("Task daily agenda para hoje quando o horário ainda não passou", () => {
    const task = baseTask({ trigger_type: "daily", time_of_day: "20:00:00" });
    const from = new Date("2026-08-18T10:00:00-03:00");
    const next = computeNextRun(task, from);
    expect(next).toEqual(new Date("2026-08-18T20:00:00-03:00"));
  });

  it("Task weekly escolhe o próximo dia da semana configurado", () => {
    // 2026-08-18 é terça-feira (weekday luxon=2 -> cron 0=dom..6=sab => 2)
    const task = baseTask({ trigger_type: "weekly", days_of_week: [5], time_of_day: "09:00:00" }); // sexta
    const from = new Date("2026-08-18T10:00:00-03:00");
    const next = computeNextRun(task, from);
    expect(next).toEqual(new Date("2026-08-21T09:00:00-03:00"));
  });

  it("Task cron usa cron-parser para calcular a próxima ocorrência", () => {
    const task = baseTask({ trigger_type: "cron", cron_expression: "0 3 * * *" }); // todo dia às 3h
    const from = new Date("2026-08-18T10:00:00-03:00");
    const next = computeNextRun(task, from);
    expect(next).toEqual(new Date("2026-08-19T03:00:00-03:00"));
  });

  it("Task cron com expressão inválida retorna null em vez de lançar", () => {
    const task = baseTask({ trigger_type: "cron", cron_expression: "not a cron" });
    expect(computeNextRun(task, new Date())).toBeNull();
  });

  it("Task after_task nunca entra no polling do scheduler (é disparada por encadeamento)", () => {
    const task = baseTask({ trigger_type: "after_task", after_task_id: 42 });
    expect(computeNextRun(task, new Date())).toBeNull();
  });
});
