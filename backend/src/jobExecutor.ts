/**
 * Serviço único de execução de um Job (correio.md módulo 2: "A execução
 * manual deverá utilizar exatamente o mesmo serviço interno utilizado pelas
 * Tasks agendadas. Não devem existir duas implementações diferentes do
 * processo de extração."). Usado tanto pela rota `POST /api/jobs/:id/execute`
 * quanto pelo `scheduler.ts`.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  appendJobExecutionLog,
  createJobExecution,
  getJobById,
  getJobExecutionById,
  getLastSuccessfulJobExecution,
  hasRunningJobExecution,
  listJobParameters,
  updateJobExecution,
  type Database,
  type ExecutionTriggerType,
  type Job,
  type JobExecution
} from "./database.js";
import { loadReportForExecution, resolveReportJson, type LoadReportForExecutionResult } from "./reportExecution.js";
import {
  applyFieldSelections,
  evaluateExpressionFromDoc,
  qlikConfigFromConnection,
  withQlikDoc,
  type QlikConfig
} from "./qlik.js";
import { resolveJobParameters } from "./jobParameters.js";
import { isDestinationAllowed } from "./destinationAllowlist.js";
import { persistData } from "./persister.js";
import type { ExtractionTemplate } from "./template.js";

export interface RunJobContext {
  database: Database;
  outputDir: string;
  allowedDestinations: Set<string>;
}

export interface RunJobOptions {
  triggerType: ExecutionTriggerType;
  taskExecutionId?: number | null;
  startedBy?: string | null;
  manualOverrides?: Record<string, string | string[]>;
}

export class JobExecutionRejectedError extends Error {}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Execução excedeu o timeout de ${timeoutMs}ms.`)), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

/**
 * Garante que o subdiretório de saída de um Job fique dentro do `OUTPUT_DIR`
 * sancionado — o operador pode digitar livremente o "Diretório de saída"
 * (decisão do usuário, ver plano/`correio.md`), mas o processo roda em
 * container Linux com um único volume de saída; `..`/paths absolutos fora
 * dele nunca são aceitos.
 */
function resolveOutputDirectory(baseDir: string, subpath: string | null | undefined): string {
  const cleaned = (subpath ?? "").trim();
  if (!cleaned) return path.resolve(baseDir);
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, cleaned);
  if (resolved !== resolvedBase && !resolved.startsWith(resolvedBase + path.sep)) {
    throw new Error("Diretório de saída inválido — precisa ficar dentro do diretório de saída configurado (OUTPUT_DIR).");
  }
  return resolved;
}

function resolveOutputFilename(job: Job, executionId: number): string {
  if (job.output_filename_mode === "custom" && job.output_filename) {
    // Nunca aceitar separador de caminho vindo do nome do arquivo — o
    // diretório já foi resolvido separadamente acima.
    return path.basename(job.output_filename);
  }
  return `job-${job.id}-run-${executionId}.json`;
}

/** Extrai um array de registros "achatados" de um JSON final para gravação no PostgreSQL. */
function jsonToRecords(finalJson: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(finalJson)) {
    return finalJson.map((item) =>
      item !== null && typeof item === "object" && !Array.isArray(item)
        ? (item as Record<string, unknown>)
        : { value: item }
    );
  }
  if (finalJson !== null && typeof finalJson === "object") {
    return [finalJson as Record<string, unknown>];
  }
  return [];
}

async function logStep(
  database: Database,
  executionId: number,
  step: string,
  message: string,
  level: "info" | "warning" | "error" = "info"
): Promise<void> {
  await appendJobExecutionLog(database, executionId, step, level, message);
}

/**
 * Executa um Job uma vez (correio.md §5 "Fluxo completo de execução").
 * Lança `JobExecutionRejectedError` quando a política de concorrência
 * (`reject`, ou `queue` — que hoje se comporta como `reject`, sem fila real)
 * recusa a execução por já haver uma em andamento; o chamador decide como
 * reportar isso (a rota HTTP devolve 409, o scheduler apenas registra e
 * segue para a próxima Task).
 */
export async function runJob(ctx: RunJobContext, jobId: number, opts: RunJobOptions): Promise<JobExecution> {
  const job = await getJobById(ctx.database, jobId);
  if (!job) {
    throw new Error(`Job com ID ${jobId} não encontrado.`);
  }
  if (job.status !== "active") {
    throw new Error(`O Job '${job.name}' está inativo.`);
  }

  const loaded = await loadReportForExecution(ctx.database, job.report_id);
  if ("error" in loaded) {
    throw new Error(`Report do Job '${job.name}' não está pronto para execução: ${loaded.error.error}`);
  }
  const { report, templateVersion, fullApp } = loaded;

  if (job.concurrency_policy !== "allow") {
    // "queue" ainda não tem fila real nesta versão — comporta-se como
    // "reject" (ver correio.md módulo 2 e limitação documentada no plano).
    const running = await hasRunningJobExecution(ctx.database, jobId);
    if (running) {
      throw new JobExecutionRejectedError(
        `O Job '${job.name}' já está em execução e a política de concorrência é '${job.concurrency_policy}'.`
      );
    }
  }

  const execution = await createJobExecution(ctx.database, {
    job_id: job.id,
    report_id: report.id,
    task_execution_id: opts.taskExecutionId ?? null,
    started_by: opts.startedBy ?? null,
    trigger_type: opts.triggerType
  });

  await logStep(ctx.database, execution.id, "validation", `Job '${job.name}' e Report '${report.name}' validados.`);

  const qlikConfig: QlikConfig = qlikConfigFromConnection(fullApp.connection);
  const parameters = await listJobParameters(ctx.database, job.id);
  const selections = resolveJobParameters(parameters, opts.manualOverrides ?? {});

  let attempt = 0;
  const maxAttempts = Math.max(1, job.max_retries + 1);
  let lastError: Error | null = null;

  while (attempt < maxAttempts) {
    attempt += 1;
    try {
      const result = await withTimeout(
        runAttempt(ctx, job, report, templateVersion, fullApp, execution.id, qlikConfig, selections),
        job.timeout_ms
      );

      await updateJobExecution(ctx.database, execution.id, {
        status: result.skipped ? "skipped" : "success",
        finished_at: new Date(),
        parameters_resolved: selections,
        rows_read: result.rowCount,
        rows_transformed: result.rowCount,
        rows_written: result.rowsWritten,
        rows_rejected: 0,
        output_file: result.outputFile,
        pg_destination: result.pgDestination,
        result_summary:
          (result.skipped
            ? "Execução pulada: nenhuma mudança detectada (key_event_check_expression)."
            : `Extração concluída com ${result.rowCount} linha(s).`) +
          (result.keyEventValue !== null ? ` [key=${result.keyEventValue}]` : "")
      });
      await logStep(ctx.database, execution.id, "finish", "Sessão Qlik encerrada; execução finalizada.");
      return (await getJobExecutionById(ctx.database, execution.id)) ?? execution;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      await logStep(
        ctx.database,
        execution.id,
        "attempt",
        `Tentativa ${attempt}/${maxAttempts} falhou: ${lastError.message}`,
        "error"
      );
      if (attempt < maxAttempts && job.retry_interval_ms > 0) {
        await sleep(job.retry_interval_ms);
      }
    }
  }

  await updateJobExecution(ctx.database, execution.id, {
    status: "failed",
    finished_at: new Date(),
    parameters_resolved: selections,
    error_message: lastError?.message ?? "Falha desconhecida."
  });
  throw lastError ?? new Error("Falha desconhecida ao executar o Job.");
}

interface AttemptResult {
  finalJson: unknown;
  rowCount: number;
  rowsWritten: number | null;
  outputFile: string | null;
  pgDestination: string | null;
  skipped: boolean;
  /** Valor atual do key_event_check_expression, guardado no result_summary
   *  para comparação na próxima execução — null quando o Job não usa dedup. */
  keyEventValue: string | null;
}

type LoadedReport = Extract<LoadReportForExecutionResult, { report: unknown }>;

async function runAttempt(
  ctx: RunJobContext,
  job: Job,
  report: LoadedReport["report"],
  templateVersion: LoadedReport["templateVersion"],
  fullApp: LoadedReport["fullApp"],
  executionId: number,
  qlikConfig: QlikConfig,
  selections: Array<{ field: string; values: string[] }>
): Promise<AttemptResult> {
  return withQlikDoc(qlikConfig, fullApp.qlik_app_id, async (doc) => {
    await logStep(ctx.database, executionId, "connect", "Conectado ao Qlik e aplicativo aberto.");

    if (selections.length > 0) {
      await applyFieldSelections(doc, selections);
      await logStep(
        ctx.database,
        executionId,
        "filters",
        `${selections.length} filtro(s) de Parâmetro aplicado(s).`
      );
    }

    // key_event_check_expression: se o valor não mudou desde a última
    // execução com sucesso, pula a gravação (evita reenviar duplicado). O
    // valor é guardado no `result_summary` da execução (ver runJob) para
    // comparação na próxima rodada — não há coluna dedicada, para não
    // acrescentar uma coluna só usada por essa checagem opcional.
    let keyEventValue: string | null = null;
    if (job.key_event_check_expression) {
      const current = await evaluateExpressionFromDoc(doc, job.key_event_check_expression);
      keyEventValue = current.qText;
      const previousExecution = await getLastSuccessfulJobExecution(ctx.database, job.id);
      const previousKey = (previousExecution?.result_summary ?? "").match(/\[key=(.*)\]$/)?.[1];
      if (previousKey !== undefined && previousKey === keyEventValue) {
        await logStep(ctx.database, executionId, "dedupe", "Valor de key_event_check_expression inalterado — execução pulada.");
        return {
          finalJson: null,
          rowCount: 0,
          rowsWritten: null,
          outputFile: null,
          pgDestination: null,
          skipped: true,
          keyEventValue
        };
      }
    }

    const { finalJson, maxGroupRowCount } = await resolveReportJson(
      ctx.database,
      qlikConfig,
      report,
      templateVersion,
      fullApp,
      executionId,
      doc
    );
    await logStep(ctx.database, executionId, "transform", "Template JSON resolvido com os dados do Qlik.");

    let outputFile: string | null = null;
    let pgDestination: string | null = null;
    let rowsWritten: number | null = null;

    if (job.destination_type === "file" || job.destination_type === "file_and_postgres") {
      const outputDirectory = resolveOutputDirectory(ctx.outputDir, job.output_directory);
      await mkdir(outputDirectory, { recursive: true });
      const filename = resolveOutputFilename(job, executionId);
      outputFile = path.join(outputDirectory, filename);
      if (job.protect_output_file && existsSync(outputFile)) {
        throw new Error(`Arquivo de saída '${filename}' já existe e "Protect Output File" está ativo.`);
      }
      await writeFile(outputFile, JSON.stringify(finalJson, null, 2), "utf-8");
      await logStep(ctx.database, executionId, "file", `Arquivo gravado em ${outputFile}.`);
    }

    if (job.destination_type === "postgres" || job.destination_type === "file_and_postgres") {
      if (!job.pg_schema || !job.pg_table || !job.pg_persist_strategy) {
        throw new Error("Destino PostgreSQL do Job está incompleto (schema/tabela/estratégia).");
      }
      if (!isDestinationAllowed(ctx.allowedDestinations, job.pg_schema, job.pg_table)) {
        throw new Error(`Destino '${job.pg_schema}.${job.pg_table}' não está na allowlist (ALLOWED_DESTINATIONS).`);
      }
      const records = jsonToRecords(finalJson);
      const syntheticTemplate: ExtractionTemplate = {
        name: job.name,
        version: 1,
        source: { connectionId: fullApp.connection_id, appId: fullApp.id },
        query: { dimensions: [], measures: [], pageSize: 1000 },
        mapping: [],
        destination: {
          schema: job.pg_schema,
          table: job.pg_table,
          mode: job.pg_persist_strategy,
          conflictKeys: job.pg_upsert_keys ?? undefined
        }
      };
      const persistResult = await persistData(ctx.database, syntheticTemplate, { rowCount: records.length, records });
      pgDestination = `${persistResult.schema}.${persistResult.table} (${persistResult.mode})`;
      rowsWritten = persistResult.rowCount;
      await logStep(ctx.database, executionId, "postgres", `${persistResult.rowCount} linha(s) gravada(s) em ${pgDestination}.`);
    }

    return {
      finalJson,
      rowCount: maxGroupRowCount,
      rowsWritten,
      outputFile,
      pgDestination,
      skipped: false,
      keyEventValue
    };
  });
}
