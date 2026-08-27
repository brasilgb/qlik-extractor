import cors from "@fastify/cors";
import multipart, { type MultipartFile } from "@fastify/multipart";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import {
  type App,
  type Connection,
  type Database,
  type Report,
  type ReportTag,
  type ReportTemplateVersion,
  type TagSourceType,
  type ReportStatus,
  type UpdateReportTag,
  createApp,
  createConnection,
  createConnectionSchema,
  deleteOrDisableApp,
  deleteOrDisableReport,
  deleteReportCascade,
  getAppById,
  getAppRowById,
  getReportTagById,
  listConnections, // <-- Adicionado para clareza, sem mudança real
  listAppsByConnection,
  listReportTagsByTemplateVersion,
  getConnectionById,
  createTemplateVersionForReport,
  createReport,
  getReportById,
  getRunById,
  getTemplateVersionById,
  listReports,
  listRuns,
  migrate,
  recordRun,
  RunStatus,
  runStatusSchema,
  setActiveTemplateVersion,
  setConnectionTestResult,
  setReportStatus,
  syncApps,
  updateConnection,
  updateConnectionSchema,
  updateReport,
  updateReportTag,
  upsertTagsForTemplateVersion,
  // Jobs, Tasks e Histórico de Execuções (correio.md módulos 2-4)
  createJob,
  createTask,
  createTaskExecution,
  deleteOrDisableJob,
  deleteOrDisableTask,
  executionStatusSchema,
  executionTriggerTypeSchema,
  getJobById,
  getJobExecutionById,
  getTaskById,
  getTaskExecutionById,
  jobConcurrencyPolicySchema,
  jobDestinationTypeSchema,
  jobParameterComputedKindSchema,
  jobParameterValueModeSchema,
  jobPersistStrategySchema,
  jobStatusSchema,
  listJobExecutionLogs,
  listJobExecutions,
  listJobParameters,
  listJobs,
  listTaskExecutions,
  listTaskJobs,
  listTasks,
  replaceJobParameters,
  replaceTaskJobs,
  setJobStatus,
  setTaskStatus,
  taskExecutionModeSchema,
  taskFailurePolicySchema,
  taskStatusSchema,
  taskTriggerTypeSchema,
  updateJob,
  updateTask
} from "./database.js";
import { generateReport } from "./reporter.js"; // <-- Adicionado para clareza, sem mudança real
import {
  checkQlik,
  extractCatalog,
  extractDataFromTemplate,
  getAppInfo, // <-- Adicionado para clareza, sem mudança real
  getAppList,
  type ExtractorConfig
} from "./extractor.js";
import {
  evaluateExpression,
  getFieldList,
  getMasterDimensions, // <-- Adicionado para clareza, sem mudança real
  getMasterMeasures,
  qlikConfigFromConnection
} from "./qlik.js";
import { extractionTemplateSchema, validateTemplate } from "./template.js";
import { assertJsonDepthWithinLimit, detectTags, JsonTooDeepError } from "./reportTags.js";
import { loadReportForExecution, resolveReportJson } from "./reportExecution.js";
import { parseAllowedDestinations } from "./destinationAllowlist.js";
import { normalizeData } from "./normalizer.js";
import { JobExecutionRejectedError, runJob, type RunJobContext } from "./jobExecutor.js";
import { computeNextRun, runTaskExecution, type SchedulerContext } from "./scheduler.js";

// Limite de tamanho para o JSON de um template enviado/colado (correio.md, seção 26).
const MAX_TEMPLATE_BYTES = 2 * 1024 * 1024; // 2 MiB

// Profundidade máxima de aninhamento aceita em um template (correio.md §28).
const MAX_TEMPLATE_JSON_DEPTH = 20;

// Tamanho máximo de uma expressão Qlik ligada a uma Tag (correio.md §17: "tamanho limitado").
const MAX_EXPRESSION_LENGTH = 2000;

// Allowlist do tipo de origem "Application" (correio.md §13) — nenhuma outra
// chave é aceita; os valores reais só existem em tempo de execução da extração.
const APPLICATION_VALUE_OPTIONS = [
  { id: "application_id", label: "ID do aplicativo" },
  { id: "application_name", label: "Nome do aplicativo" },
  { id: "extraction_timestamp", label: "Data/hora da extração" },
  { id: "report_id", label: "ID do Report" },
  { id: "run_id", label: "ID da execução" }
] as const;
const APPLICATION_VALUE_IDS = APPLICATION_VALUE_OPTIONS.map((option) => option.id);

// Arquivos exigidos no diretório de certificados de uma conexão (ver qlik.ts).
const REQUIRED_CERT_FILES = ["client.pem", "client_key.pem", "root.pem"];

// qlikConfigFromConnection agora mora em qlik.ts (reaproveitado por
// reportExecution.ts e jobExecutor.ts sem depender de server.ts).

const addAppBodySchema = z.object({
  qlik_app_id: z.string().min(1, "Application ID não pode ser vazio.").uuid("Application ID inválido — deve ser um UUID.")
});

const createReportBodySchema = z.object({
  name: z.string().min(3),
  description: z.string().optional(),
  connection_id: z.coerce.number(),
  app_id: z.coerce.number(),
  default_page_size: z.coerce.number().optional(),
  retain_raw_json: z.boolean().optional(),
});

const updateReportBodySchema = z.object({
  name: z.string().min(3).optional(),
  description: z.string().optional(),
  app_id: z.coerce.number().optional(),
  default_page_size: z.coerce.number().optional(),
  retain_raw_json: z.boolean().optional(),
});

const qlikHealthQuerySchema = z.object({
  connectionId: z.coerce.number().int().positive().optional()
});

const extractCatalogBodySchema = z.object({
  appId: z.coerce.number().int().positive()
});

const measureFormatSchema = z
  .object({
    type: z.enum(["currency", "percentage", "number"]),
    currency: z.string().optional(),
    scale: z.enum(["fraction", "percent"]).optional()
  })
  .superRefine((format, ctx) => {
    if (format.type === "percentage" && !format.scale) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Medidas percentuais exigem 'scale' (fraction ou percent)." });
    }
  });

// Corpo de PUT /api/reports/:id/tags/:tagId — um formato por tipo de origem
// (correio.md §12-17). A chave técnica (sourceType) nunca é o texto visual.
const updateTagBodySchema = z.discriminatedUnion("sourceType", [
  z.object({
    sourceType: z.literal("application"),
    sourceId: z.enum(APPLICATION_VALUE_IDS as [string, ...string[]]),
    sortOrder: z.number().int().min(0).nullable().optional(),
    groupName: z.string().min(1).nullable().optional()
  }),
  z.object({
    sourceType: z.literal("field"),
    sourceId: z.string().min(1),
    sortOrder: z.number().int().min(0).nullable().optional(),
    groupName: z.string().min(1).nullable().optional()
  }),
  z.object({
    sourceType: z.literal("dimension"),
    sourceLibraryId: z.string().min(1),
    sortOrder: z.number().int().min(0).nullable().optional(),
    groupName: z.string().min(1).nullable().optional()
  }),
  z.object({
    sourceType: z.literal("measure"),
    sourceLibraryId: z.string().min(1),
    format: measureFormatSchema.optional(),
    sortOrder: z.number().int().min(0).nullable().optional(),
    groupName: z.string().min(1).nullable().optional()
  }),
  z.object({
    sourceType: z.literal("expression"),
    sourceExpression: z.string().min(1).max(MAX_EXPRESSION_LENGTH),
    sortOrder: z.number().int().min(0).nullable().optional(),
    groupName: z.string().min(1).nullable().optional()
  })
]);

const previewExpressionBodySchema = z.object({
  expression: z.string().min(1).max(MAX_EXPRESSION_LENGTH)
});

const catalogQuerySchema = z.object({
  q: z.string().optional()
});

// ---------------------------------------------------------------------------
// Schemas de entrada — Jobs, Tasks e Histórico de Execuções (correio.md
// módulos 2-4).
// ---------------------------------------------------------------------------

const jobParameterInputSchema = z.object({
  fieldName: z.string().min(1),
  valueMode: jobParameterValueModeSchema,
  fixedValue: z.string().nullable().optional(),
  computedKind: jobParameterComputedKindSchema.nullable().optional(),
  sortOrder: z.number().int().optional()
});

const jobBodySchema = z.object({
  name: z.string().min(1, "Nome é obrigatório."),
  description: z.string().nullable().optional(),
  reportId: z.coerce.number(),
  status: jobStatusSchema.optional(),
  destinationType: jobDestinationTypeSchema.optional(),
  outputFilenameMode: z.enum(["default", "custom"]).optional(),
  outputFilename: z.string().nullable().optional(),
  outputDirectory: z.string().nullable().optional(),
  protectOutputFile: z.boolean().optional(),
  keyEventCheckExpression: z.string().nullable().optional(),
  pgSchema: z.string().nullable().optional(),
  pgTable: z.string().nullable().optional(),
  pgPersistStrategy: jobPersistStrategySchema.nullable().optional(),
  pgUpsertKeys: z.array(z.string()).nullable().optional(),
  pgBatchSize: z.number().int().positive().optional(),
  maxRetries: z.number().int().min(0).optional(),
  retryIntervalMs: z.number().int().min(0).optional(),
  timeoutMs: z.number().int().positive().optional(),
  concurrencyPolicy: jobConcurrencyPolicySchema.optional(),
  parameters: z.array(jobParameterInputSchema).optional()
});

const jobExecuteBodySchema = z
  .object({
    manualOverrides: z.record(z.union([z.string(), z.array(z.string())])).optional()
  })
  .optional();

const taskBodySchema = z.object({
  name: z.string().min(1, "Nome é obrigatório."),
  description: z.string().nullable().optional(),
  status: taskStatusSchema.optional(),
  triggerType: taskTriggerTypeSchema,
  timezone: z.string().optional(),
  startsAt: z.coerce.date().nullable().optional(),
  endsAt: z.coerce.date().nullable().optional(),
  intervalSeconds: z.number().int().positive().nullable().optional(),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).nullable().optional(),
  timeOfDay: z.string().nullable().optional(),
  cronExpression: z.string().nullable().optional(),
  executionMode: taskExecutionModeSchema.optional(),
  failurePolicy: taskFailurePolicySchema.optional(),
  afterTaskId: z.number().nullable().optional(),
  runOnParentFailure: z.boolean().optional(),
  jobIds: z.array(z.number()).optional()
});

const jobExecutionQuerySchema = z.object({
  jobId: z.coerce.number().optional(),
  reportId: z.coerce.number().optional(),
  appId: z.coerce.number().optional(),
  taskId: z.coerce.number().optional(),
  status: executionStatusSchema.optional(),
  triggerType: executionTriggerTypeSchema.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().optional()
});

export interface ServerOptions {
  extractor: ExtractorConfig;
  database: Database;
  reportTemplatePath: string;
  logger?: boolean;
  allowedDestinations?: string;
  /** Libera o tipo de origem "Expression" nas Tags (correio.md §17) — ver env.ts. */
  allowExpressionTags?: boolean;
}

export async function createServer(options: ServerOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? true });
  const allowExpressionTags = options.allowExpressionTags ?? false;
  const allowedDestinations = parseAllowedDestinations(options.allowedDestinations);
  // Contexto compartilhado pela execução de Job avulsa (`/api/jobs/:id/execute`)
  // e pelo scheduler de Tasks — mesmo serviço interno para os dois
  // (correio.md módulo 2: "não devem existir duas implementações diferentes").
  const runJobCtx: RunJobContext & SchedulerContext = {
    database: options.database,
    outputDir: options.extractor.outputDir,
    allowedDestinations
  };
  await app.register(cors, { origin: true });

  // Registra o plugin para processar requisições multipart (upload de arquivos)
  await app.register(multipart, {
    attachFieldsToBody: true
  });

  await migrate(options.database);

  app.get("/health", async () => ({
    ok: true,
    service: "qlik-extractor-api"
  }));

  app.get("/api/status", async () => ({
    ok: true,
    appId: options.extractor.appId,
    outputDir: options.extractor.outputDir
  }));

  app.get("/api/qlik/health", async (request, reply) => {
    const { connectionId } = qlikHealthQuerySchema.parse(request.query);
    let qlikConfig: ExtractorConfig["qlik"];

    if (connectionId) {
      const connection = await getConnectionById(options.database, connectionId);
      if (!connection || !connection.enabled) {
        return reply.code(400).send({ ok: false, status: "error", error: `Conexão com ID ${connectionId} não encontrada ou desabilitada.` });
      }
      qlikConfig = qlikConfigFromConnection(connection);
    } else {
      qlikConfig = options.extractor.qlik;
    }

    const qlik = await checkQlik(qlikConfig);
    return {
      ok: true,
      source: connectionId ? `connection:${connectionId}` : "static",
      ...qlik
    };
  });

  app.post("/api/extractions", async (request, reply) => {
    const { appId } = extractCatalogBodySchema.parse(request.body);
    let appInfo: { id: number; qlik_app_id: string } | null = null;

    try {
      const fullApp = await getAppById(options.database, appId);

      if (!fullApp || !fullApp.enabled) {
        return reply.code(404).send({ ok: false, error: `Aplicativo com ID ${appId} não encontrado ou desabilitado.` });
      }
      appInfo = { id: fullApp.id, qlik_app_id: fullApp.qlik_app_id };

      const extractorConfig: ExtractorConfig = {
        qlik: {
          host: fullApp.connection.host,
          certPath: fullApp.connection.cert_path,
          serverName: fullApp.connection.server_name,
          userDirectory: fullApp.connection.user_directory,
          userId: fullApp.connection.user_id,
        },
        appId: fullApp.qlik_app_id,
        outputDir: options.extractor.outputDir,
      };

      // 1. Executa a extração de dados do Qlik
      const result = await extractCatalog(extractorConfig);

      // 2. Gera o relatório usando o resultado da extração
      const report = await generateReport({
        reportTemplatePath: options.reportTemplatePath,
        outputDir: extractorConfig.outputDir
      }, result);

      await recordRun(options.database, {
        app_id: fullApp.id,
        qlikAppId: result.appId,
        kind: "catalog",
        status: RunStatus.SUCCESS,
        outputFile: result.outputFile
      });

      return {
        ok: true,
        status: "success",
        extraction: result,
        report: report
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Erro desconhecido";

      await recordRun(options.database, {
        app_id: appInfo?.id,
        qlikAppId: appInfo?.qlik_app_id ?? "unknown",
        kind: "catalog",
        status: RunStatus.ERROR,
        errorMessage: message
      });

      return reply.code(502).send({
        ok: false,
        status: "error",
        error: message
      });
    }
  });

  app.post("/api/preview-data", async (request, reply) => {
    try {
      const template = validateTemplate(request.body);
      const connectionId = Number(template.source.connectionId);

      const connection = await getConnectionById(options.database, connectionId);

      if (!connection || !connection.enabled) {
        return reply.code(400).send({ ok: false, status: "error", error: `Conexão com ID ${connectionId} não encontrada ou desabilitada.` });
      }

      const qlikConfig: ExtractorConfig["qlik"] = qlikConfigFromConnection(connection);

      // 1. Executa a extração em modo de prévia (apenas a primeira página)
      const extractionResult = await extractDataFromTemplate(qlikConfig, template, { preview: true });

      // 2. Normaliza a amostra de dados
      const normalizedData = normalizeData(template, extractionResult);

      // 3. Retorna os dados normalizados sem persistir ou registrar a execução
      return {
        ok: true,
        status: "preview",
        rowCount: normalizedData.rowCount,
        data: normalizedData.records
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Erro desconhecido";
      // Para prévias, retornamos o erro diretamente sem gravar no log de execuções.
      return reply.code(502).send({ ok: false, status: "error", error: message });
    }
  });

  app.get("/api/extractions", async () => ({
    ok: true,
    data: await listRuns(options.database)
  }));

  app.get("/api/extractions/:id", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const run = await getRunById(options.database, id);

    if (!run) {
      return reply.code(404).send({ ok: false, error: `Execução com ID ${id} não encontrada.` });
    }
    return { ok: true, data: run };
  });

  // client_key.pem/root.pem são lidos do mesmo diretório de `cert_path` (ver qlik.ts) —
  // key_path/ca_path são colunas legadas não usadas pela integração atual e nunca são
  // devolvidas pela API. cert_path é apenas um caminho de diretório, não um segredo, e é
  // exibido na tela de configuração.
  function omitSensitiveConnectionFields(connection: Connection) {
    const { key_path, ca_path, ...rest } = connection;
    return rest;
  }

  app.get("/api/connections", async () => {
    const connections = await listConnections(options.database);
    return { ok: true, data: connections.map(omitSensitiveConnectionFields) };
  });

  app.post("/api/connections", async (request, reply) => {
    try {
      const newConnectionData = createConnectionSchema.parse(request.body);
      const connection = await createConnection(options.database, newConnectionData);
      return reply.code(201).send({ ok: true, status: "connection_created", data: omitSensitiveConnectionFields(connection) });
    } catch (error: unknown) {
      // Verifica se o erro é uma violação de constraint única do PostgreSQL (código '23505')
      if (error instanceof Error && "code" in error && error.code === "23505") {
        return reply.code(409).send({ ok: false, error: "Já existe uma conexão com este nome." });
      }
      const message = error instanceof z.ZodError ? error.issues.map((i) => i.message).join("; ") : error instanceof Error ? error.message : "Erro ao criar conexão";

      return reply.code(400).send({ ok: false, status: "error", error: message });
    }
  });

  app.put("/api/connections/:id", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    try {
      const patch = updateConnectionSchema.parse(request.body);
      const connection = await updateConnection(options.database, id, patch);
      if (!connection) {
        return reply.code(404).send({ ok: false, error: `Conexão com ID ${id} não encontrada.` });
      }
      return { ok: true, data: omitSensitiveConnectionFields(connection) };
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "23505") {
        return reply.code(409).send({ ok: false, error: "Já existe uma conexão com este nome." });
      }
      const message = error instanceof Error ? error.message : "Erro ao atualizar conexão";
      return reply.code(400).send({ ok: false, error: message });
    }
  });

  /**
   * Testa uma conexão real com o Qlik: valida campos, confirma os arquivos
   * de certificado exigidos e abre uma sessão real, fechando-a em finally
   * (dentro de checkQlik/withQlikGlobal). Nunca devolve stack trace ou
   * detalhes de certificado ao frontend — só uma mensagem amigável.
   */
  app.post("/api/connections/:id/test", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const connection = await getConnectionById(options.database, id);
    if (!connection) {
      return reply.code(404).send({ ok: false, error: `Conexão com ID ${id} não encontrada.` });
    }

    const missingFiles = REQUIRED_CERT_FILES.filter((file) => !existsSync(join(connection.cert_path, file)));
    if (missingFiles.length > 0) {
      await setConnectionTestResult(options.database, id, "error");
      return reply.code(400).send({
        ok: false,
        status: "error",
        error: "Não foi possível conectar ao Qlik Sense. Verifique o servidor, a porta e os certificados."
      });
    }

    try {
      await checkQlik(qlikConfigFromConnection(connection));
      await setConnectionTestResult(options.database, id, "success");
      return { ok: true, status: "success", message: "Conexão realizada com sucesso." };
    } catch {
      await setConnectionTestResult(options.database, id, "error");
      return reply.code(502).send({
        ok: false,
        status: "error",
        error: "Não foi possível conectar ao Qlik Sense. Verifique o servidor, a porta e os certificados."
      });
    }
  });

  app.get("/api/reports", async () => ({
    ok: true,
    data: await listReports(options.database)
  }));

  app.get("/api/reports/:id", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const report = await getReportById(options.database, id);
    if (!report) {
      return reply.code(404).send({ ok: false, error: `Report com ID ${id} não encontrado.` });
    }

    const activeTemplateVersion = report.active_template_version_id
      ? await getTemplateVersionById(options.database, report.active_template_version_id)
      : null;

    return { ok: true, data: { ...report, activeTemplateVersion } };
  });

  app.post("/api/reports", async (request, reply) => {
    const reportData = createReportBodySchema.parse(request.body);
    const slug = reportData.name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
    try {
      const app = await getAppById(options.database, reportData.app_id);
      if (!app || !app.enabled) {
        return reply.code(400).send({ ok: false, error: `Aplicativo com ID ${reportData.app_id} não encontrado ou desabilitado.` });
      }
      if (app.connection_id !== reportData.connection_id) {
        return reply.code(400).send({ ok: false, error: "O aplicativo informado não pertence à conexão informada." });
      }

      const report = await createReport(options.database, { ...reportData, slug });
      return reply.code(201).send({ ok: true, data: report });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Erro ao criar o report.";
      return reply.code(400).send({ ok: false, error: message });
    }
  });

  app.put("/api/reports/:id", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const patch = updateReportBodySchema.parse(request.body);
    try {
      if (patch.app_id !== undefined) {
        const current = await getReportById(options.database, id);
        if (!current) {
          return reply.code(404).send({ ok: false, error: `Report com ID ${id} não encontrado.` });
        }
        if (patch.app_id !== current.app_id) {
          const app = await getAppById(options.database, patch.app_id);
          if (!app || !app.enabled) {
            return reply.code(400).send({ ok: false, error: `Aplicativo com ID ${patch.app_id} não encontrado ou desabilitado.` });
          }
          if (app.connection_id !== current.connection_id) {
            return reply.code(400).send({ ok: false, error: "O aplicativo informado não pertence à conexão deste report." });
          }
        }
      }
      const report = await updateReport(options.database, id, patch);
      if (!report) {
        return reply.code(404).send({ ok: false, error: `Report com ID ${id} não encontrado.` });
      }
      return { ok: true, data: report };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Erro ao atualizar o report.";
      return reply.code(400).send({ ok: false, error: message });
    }
  });

  const deleteReportQuerySchema = z.object({
    // ?cascade=true força a exclusão do Report junto com os Jobs vinculados
    // (deleteReportCascade) — só deve ser enviado após o operador confirmar
    // explicitamente, vendo a lista de Jobs que serão perdidos.
    cascade: z
      .enum(["true", "false"])
      .optional()
      .transform((v) => v === "true")
  });

  app.delete("/api/reports/:id", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const { cascade } = deleteReportQuerySchema.parse(request.query);
    const report = await getReportById(options.database, id);
    if (!report) return reply.code(404).send({ ok: false, error: `Report com ID ${id} não encontrado.` });

    if (cascade) {
      const result = await deleteReportCascade(options.database, id);
      return {
        ok: true,
        status: "deleted",
        message:
          result.deletedJobs > 0
            ? `Report removido junto com ${result.deletedJobs} Job(s) vinculado(s) e seu histórico de execuções.`
            : "Report removido."
      };
    }

    const result = await deleteOrDisableReport(options.database, id);
    return {
      ok: true,
      status: result.deleted ? "deleted" : "disabled",
      message: result.deleted
        ? "Report removido."
        : "Este Report tem Jobs vinculados e não pode ser excluído sem removê-los — foi apenas desativado.",
      blockingJobs: result.blockingJobs
    };
  });

  /**
   * Recebe o contrato JSON de um Report, por upload de arquivo (multipart) ou
   * colagem/editor (corpo application/json). Detecta templates legados,
   * valida contra o schema v1 + regras cruzadas, versiona de forma imutável
   * e nunca executa nada do conteúdo recebido.
   */
  app.post("/api/reports/:id/templates", async (request, reply) => {
    const { id: reportId } = z.object({ id: z.coerce.number() }).parse(request.params);
    const report = await getReportById(options.database, reportId);
    if (!report) {
      return reply.code(404).send({ ok: false, error: `Report com ID ${reportId} não encontrado.` });
    }

    let buffer: Buffer;
    let fileName: string;
    const contentType = request.headers["content-type"] ?? "";

    if (contentType.includes("multipart/form-data")) {
      // O plugin multipart está registrado com `attachFieldsToBody: true` (para
      // outros usos no app), o que faz o arquivo chegar em `request.body.file`
      // em vez de via `request.file()` — chamar `request.file()` aqui sempre
      // retorna undefined porque o stream de partes já foi consumido e anexado
      // ao body. Ver README do @fastify/multipart, seção "attachFieldsToBody".
      const body = request.body as Record<string, unknown> | undefined;
      const fileData = body?.file as MultipartFile | undefined;
      if (!fileData || typeof fileData.toBuffer !== "function") {
        return reply.code(400).send({ ok: false, error: "Nenhum arquivo de template enviado." });
      }
      // Aceita .json sempre; .txt só por compatibilidade com templates antigos
      // que contenham JSON válido (correio.md §1) — o conteúdo ainda precisa
      // ser JSON válido, verificado logo abaixo.
      const looksLikeTxt = fileData.filename.toLowerCase().endsWith(".txt");
      if (fileData.mimetype !== "application/json" && !(looksLikeTxt && fileData.mimetype.startsWith("text/"))) {
        return reply.code(400).send({ ok: false, error: "O template deve ser um arquivo .json (ou .txt com JSON válido)." });
      }
      buffer = await fileData.toBuffer();
      // Sanitiza o nome apenas para exibição/auditoria — nunca é usado como caminho de armazenamento.
      fileName = fileData.filename.replace(/[^a-zA-Z0-9_.\-]/g, "_").slice(0, 200);
    } else {
      if (request.body === undefined || request.body === null) {
        return reply.code(400).send({ ok: false, error: "Corpo do template vazio." });
      }
      buffer = Buffer.from(JSON.stringify(request.body), "utf-8");
      fileName = `${report.slug}-colado-${Date.now()}.json`;
    }

    if (buffer.length === 0) {
      return reply.code(400).send({ ok: false, error: "Template vazio." });
    }
    if (buffer.length > MAX_TEMPLATE_BYTES) {
      return reply.code(413).send({ ok: false, error: `Template excede o limite de ${MAX_TEMPLATE_BYTES} bytes.` });
    }

    let templateJson: unknown;
    try {
      templateJson = JSON.parse(buffer.toString("utf-8"));
    } catch {
      return reply.code(400).send({ ok: false, error: "JSON inválido." });
    }

    try {
      assertJsonDepthWithinLimit(templateJson, MAX_TEMPLATE_JSON_DEPTH);
    } catch (error) {
      if (error instanceof JsonTooDeepError) {
        return reply.code(400).send({ ok: false, error: error.message });
      }
      throw error;
    }

    try {
      const sha256 = createHash("sha256").update(buffer).digest("hex");
      const previousTemplateVersionId = report.active_template_version_id;
      const detected = detectTags(templateJson);

      // Preserva o conteúdo original do template — nunca alteramos o JSON enviado.
      const version = await createTemplateVersionForReport(options.database, {
        reportId,
        templateName: report.name,
        originalFileName: fileName,
        originalJson: templateJson,
        sha256
      });

      // Remove Tags duplicadas da lista de configuração (detectTags já dedup por
      // nome) sem alterar as ocorrências reais no template — cada ocorrência
      // continua registrada em report_tag_occurrences.
      const tags = await upsertTagsForTemplateVersion(
        options.database,
        version.id,
        {
          tags: detected.tags,
          occurrences: detected.occurrences.map((occurrence) => ({ tag: occurrence.tag, jsonPath: occurrence.jsonPath }))
        },
        previousTemplateVersionId
      );

      await setActiveTemplateVersion(options.database, reportId, version.id);
      // Nunca marcamos como válido/publicado só porque o JSON é sintaticamente
      // correto — a promoção para 'valid' só acontece em /validate, depois que
      // todas as Tags obrigatórias estiverem ligadas (correio.md §5, §27).
      await setReportStatus(options.database, reportId, "mapping");

      return {
        ok: true,
        status: "template_uploaded",
        reportId,
        fileName,
        version: version.version,
        tagCount: tags.length
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Erro ao processar o template.";
      return reply.code(500).send({ ok: false, error: message });
    }
  });

  function tagPatchFromExisting(tag: ReportTag, status: ReportTag["status"]): UpdateReportTag {
    return {
      source_type: tag.source_type,
      source_id: tag.source_id,
      source_label: tag.source_label,
      source_library_id: tag.source_library_id,
      source_expression: tag.source_expression,
      source_format: tag.source_format,
      sort_order: tag.sort_order,
      group_name: tag.group_name,
      status,
      updated_by: tag.updated_by
    };
  }

  /**
   * Núcleo da validação geral do Report (correio.md §27): revalida cada Tag
   * ligada contra o catálogo atual do aplicativo (marca `stale` quando a
   * origem sumiu), confere Grupo obrigatório em Tags dentro de array e escala
   * em medidas percentuais. Só promove o Report de draft/mapping para `valid`
   * quando não sobra nenhuma pendência — nunca promove para `published`.
   */
  async function runTagsValidation(reportId: number) {
    const report = await getReportById(options.database, reportId);
    if (!report) {
      return { notFound: true as const };
    }
    if (!report.active_template_version_id) {
      return { noTemplate: true as const };
    }

    const version = await getTemplateVersionById(options.database, report.active_template_version_id);
    if (!version) {
      return { versionMissing: true as const };
    }

    const fullApp = await getAppById(options.database, report.app_id);
    if (!fullApp || !fullApp.enabled) {
      return { appMissing: true as const };
    }
    const qlikConfig = qlikConfigFromConnection(fullApp.connection);

    const tags = await listReportTagsByTemplateVersion(options.database, version.id);
    const errors: Array<{ tag: string; message: string }> = [];

    // Ordens ambíguas (correio.md §18: "não permitir duas Tags do mesmo grupo
    // com a mesma ordem quando isso provocar ambiguidade").
    const tagsByOrderKey = new Map<string, ReportTag[]>();
    for (const tag of tags) {
      if (tag.group_name && tag.sort_order !== null && tag.sort_order !== undefined) {
        const key = `${tag.group_name}::${tag.sort_order}`;
        if (!tagsByOrderKey.has(key)) tagsByOrderKey.set(key, []);
        tagsByOrderKey.get(key)!.push(tag);
      }
    }
    for (const sameOrderTags of tagsByOrderKey.values()) {
      if (sameOrderTags.length > 1) {
        for (const tag of sameOrderTags) {
          errors.push({
            tag: tag.tag,
            message: `Ordem ${tag.sort_order} duplicada no grupo '${tag.group_name}' — duas Tags do mesmo grupo não podem ter a mesma Ordem.`
          });
        }
      }
    }

    let fieldIds: Set<string> | null = null;
    let dimensionIds: Set<string> | null = null;
    let measureIds: Set<string> | null = null;

    for (const tag of tags) {
      if (tag.status === "pending" || !tag.source_type) {
        errors.push({ tag: tag.tag, message: "Tag ainda não está ligada a uma origem." });
        continue;
      }

      const insideArray = tag.first_json_path.includes("[*]");
      if (insideArray && !tag.group_name) {
        errors.push({ tag: tag.tag, message: "Tag dentro de um array precisa de um Grupo." });
      }
      // Grupo só tem efeito para repetir linhas dentro de um array do
      // template (ver resolveReportJson/substituteTagsGrouped) — numa Tag
      // fora de array o valor do grupo nunca chega a ser aplicado, e a Tag
      // fica silenciosamente sem substituir (bug real de produção: Report
      // "válido" devolvendo o texto da Tag em vez do valor).
      if (!insideArray && tag.group_name) {
        errors.push({
          tag: tag.tag,
          message: `Tag fora de um array não pode ter Grupo (tem '${tag.group_name}') — remova o Grupo, ele nunca seria aplicado ao valor final.`
        });
      }

      let stillFound = true;
      let expressionErrorAlreadyReported = false;
      if (tag.source_type === "field") {
        if (!fieldIds) {
          fieldIds = new Set((await getFieldList(qlikConfig, fullApp.qlik_app_id)).map((f) => f.id));
        }
        stillFound = !!tag.source_id && fieldIds.has(tag.source_id);
      } else if (tag.source_type === "dimension") {
        if (!dimensionIds) {
          dimensionIds = new Set((await getMasterDimensions(qlikConfig, fullApp.qlik_app_id)).map((d) => d.qLibraryId));
        }
        stillFound = !!tag.source_library_id && dimensionIds.has(tag.source_library_id);
      } else if (tag.source_type === "measure") {
        if (!measureIds) {
          measureIds = new Set((await getMasterMeasures(qlikConfig, fullApp.qlik_app_id)).map((m) => m.qLibraryId));
        }
        stillFound = !!tag.source_library_id && measureIds.has(tag.source_library_id);
        const format = tag.source_format as { type?: string; scale?: string } | null;
        if (stillFound && format?.type === "percentage" && !format.scale) {
          errors.push({ tag: tag.tag, message: "Medida percentual sem escala definida." });
        }
      } else if (tag.source_type === "expression") {
        if (!allowExpressionTags) {
          stillFound = false;
          expressionErrorAlreadyReported = true;
          errors.push({ tag: tag.tag, message: "Expression está desabilitada neste ambiente." });
        } else if (!tag.source_expression) {
          stillFound = false;
        } else {
          // correio.md §17, §27: "validar a expressão por meio de uma prévia
          // no Qlik" — nunca aceitar a expressão apenas por estar preenchida.
          try {
            await evaluateExpression(qlikConfig, fullApp.qlik_app_id, tag.source_expression);
          } catch {
            stillFound = false;
            expressionErrorAlreadyReported = true;
            errors.push({ tag: tag.tag, message: "A expressão não pôde ser validada por uma prévia no Qlik." });
          }
        }
      }

      if (!stillFound) {
        // Expression usa `invalid` (configuração incompatível) — `stale` é
        // reservado para uma origem que existia e sumiu do catálogo
        // (correio.md §22), o que não é o caso de uma expressão malformada.
        const nextStatus = tag.source_type === "expression" ? "invalid" : "stale";
        await updateReportTag(options.database, tag.id, tagPatchFromExisting(tag, nextStatus));
        if (!expressionErrorAlreadyReported) {
          errors.push({ tag: tag.tag, message: "A origem desta Tag não foi localizada no catálogo atual do aplicativo." });
        }
      } else if (tag.status === "stale" || tag.status === "invalid") {
        await updateReportTag(options.database, tag.id, tagPatchFromExisting(tag, "configured"));
      }
    }

    const refreshedTags = await listReportTagsByTemplateVersion(options.database, version.id);
    const valid = errors.length === 0 && refreshedTags.length > 0;

    if (valid && (report.status === "mapping" || report.status === "draft")) {
      await setReportStatus(options.database, reportId, "valid");
    } else if (!valid && report.status === "valid") {
      await setReportStatus(options.database, reportId, "mapping");
    }

    return {
      ok: true as const,
      reportId,
      templateVersion: version.version,
      valid,
      tags: refreshedTags,
      errors
    };
  }

  async function handleTagsValidateRequest(request: FastifyRequest, reply: FastifyReply) {
    const { id: reportId } = z.object({ id: z.coerce.number() }).parse(request.params);
    const result = await runTagsValidation(reportId);
    if ("notFound" in result) {
      return reply.code(404).send({ ok: false, error: `Report com ID ${reportId} não encontrado.` });
    }
    if ("noTemplate" in result) {
      return reply.code(400).send({ ok: false, error: "Nenhum template enviado para este report ainda." });
    }
    if ("versionMissing" in result) {
      return reply.code(404).send({ ok: false, error: "Versão de template ativa não encontrada." });
    }
    if ("appMissing" in result) {
      return reply.code(400).send({ ok: false, error: "Aplicativo do report não encontrado ou desabilitado." });
    }
    return {
      ...result,
      note: result.valid
        ? "Todas as Tags obrigatórias estão ligadas e válidas."
        : "Corrija as pendências listadas em 'errors' antes de considerar este Report válido."
    };
  }

  // Alias mantido por compatibilidade com a tela de Validação existente.
  app.post("/api/reports/:id/validate", handleTagsValidateRequest);
  // Nome previsto no contrato de endpoints do correio.md (§25).
  app.post("/api/reports/:id/tags/validate", handleTagsValidateRequest);

  /**
   * Lista as Tags detectadas na versão de template ativa de um Report, na
   * ordem em que apareceram no template (correio.md §9).
   */
  app.get("/api/reports/:id/tags", async (request, reply) => {
    const { id: reportId } = z.object({ id: z.coerce.number() }).parse(request.params);
    const report = await getReportById(options.database, reportId);
    if (!report) {
      return reply.code(404).send({ ok: false, error: `Report com ID ${reportId} não encontrado.` });
    }
    if (!report.active_template_version_id) {
      return reply.code(400).send({ ok: false, error: "Nenhum template enviado para este report ainda." });
    }

    const tags = await listReportTagsByTemplateVersion(options.database, report.active_template_version_id);
    return {
      ok: true,
      reportId,
      templateVersionId: report.active_template_version_id,
      allowExpressionTags,
      tags
    };
  });

  app.get("/api/reports/:id/tags/:tagId", async (request, reply) => {
    const { id: reportId, tagId } = z.object({ id: z.coerce.number(), tagId: z.coerce.number() }).parse(request.params);
    const report = await getReportById(options.database, reportId);
    if (!report) {
      return reply.code(404).send({ ok: false, error: `Report com ID ${reportId} não encontrado.` });
    }
    const tag = await getReportTagById(options.database, tagId);
    if (!tag || tag.template_version_id !== report.active_template_version_id) {
      return reply.code(404).send({ ok: false, error: `Tag com ID ${tagId} não encontrada neste report.` });
    }
    return { ok: true, data: tag };
  });

  /**
   * Liga uma Tag a uma fonte real do aplicativo (correio.md §11-17). Não
   * aceita nenhum campo que pertença a outro Report/aplicação — a origem é
   * sempre resolvida/confirmada contra o catálogo do próprio app do Report,
   * nunca aceita a partir de um ID digitado livremente pelo frontend.
   */
  app.put("/api/reports/:id/tags/:tagId", async (request, reply) => {
    const { id: reportId, tagId } = z.object({ id: z.coerce.number(), tagId: z.coerce.number() }).parse(request.params);
    const report = await getReportById(options.database, reportId);
    if (!report) {
      return reply.code(404).send({ ok: false, error: `Report com ID ${reportId} não encontrado.` });
    }
    const tag = await getReportTagById(options.database, tagId);
    if (!tag || tag.template_version_id !== report.active_template_version_id) {
      return reply.code(404).send({ ok: false, error: `Tag com ID ${tagId} não encontrada neste report.` });
    }

    const parsedBody = updateTagBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      return reply.code(400).send({ ok: false, error: parsedBody.error.issues.map((i) => i.message).join("; ") });
    }
    const body = parsedBody.data;

    const fullApp = await getAppById(options.database, report.app_id);
    if (!fullApp || !fullApp.enabled) {
      return reply.code(400).send({ ok: false, error: "Aplicativo do report não encontrado ou desabilitado." });
    }
    const qlikConfig = qlikConfigFromConnection(fullApp.connection);

    let patch: UpdateReportTag;

    if (body.sourceType === "application") {
      const option = APPLICATION_VALUE_OPTIONS.find((o) => o.id === body.sourceId);
      patch = {
        source_type: "application",
        source_id: body.sourceId,
        source_label: option?.label ?? body.sourceId,
        source_library_id: null,
        source_expression: null,
        source_format: null,
        sort_order: body.sortOrder ?? null,
        group_name: body.groupName ?? null,
        status: "configured"
      };
    } else if (body.sourceType === "field") {
      const fields = await getFieldList(qlikConfig, fullApp.qlik_app_id);
      const field = fields.find((f) => f.id === body.sourceId);
      if (!field) {
        return reply.code(400).send({ ok: false, error: "Campo não encontrado no catálogo deste aplicativo." });
      }
      patch = {
        source_type: "field",
        source_id: field.id,
        source_label: field.name,
        source_library_id: null,
        source_expression: null,
        source_format: null,
        sort_order: body.sortOrder ?? null,
        group_name: body.groupName ?? null,
        status: "configured"
      };
    } else if (body.sourceType === "dimension") {
      const dimensions = await getMasterDimensions(qlikConfig, fullApp.qlik_app_id);
      const dimension = dimensions.find((d) => d.qLibraryId === body.sourceLibraryId);
      if (!dimension) {
        return reply.code(400).send({ ok: false, error: "Dimensão mestre não encontrada no catálogo deste aplicativo." });
      }
      patch = {
        source_type: "dimension",
        source_id: null,
        source_label: dimension.title,
        source_library_id: dimension.qLibraryId,
        source_expression: null,
        source_format: null,
        sort_order: body.sortOrder ?? null,
        group_name: body.groupName ?? null,
        status: "configured"
      };
    } else if (body.sourceType === "measure") {
      const measures = await getMasterMeasures(qlikConfig, fullApp.qlik_app_id);
      const measure = measures.find((m) => m.qLibraryId === body.sourceLibraryId);
      if (!measure) {
        return reply.code(400).send({ ok: false, error: "Medida mestre não encontrada no catálogo deste aplicativo." });
      }
      patch = {
        source_type: "measure",
        source_id: null,
        source_label: measure.title,
        source_library_id: measure.qLibraryId,
        source_expression: null,
        source_format: body.format ?? measure.numFormat ?? null,
        sort_order: body.sortOrder ?? null,
        group_name: body.groupName ?? null,
        status: "configured"
      };
    } else {
      if (!allowExpressionTags) {
        return reply.code(403).send({ ok: false, error: "O tipo Expression está desabilitado neste ambiente (ALLOW_EXPRESSION_TAGS)." });
      }
      try {
        await evaluateExpression(qlikConfig, fullApp.qlik_app_id, body.sourceExpression);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Expressão inválida.";
        return reply.code(400).send({ ok: false, error: message });
      }
      patch = {
        source_type: "expression",
        source_id: null,
        source_label: null,
        source_library_id: null,
        source_expression: body.sourceExpression,
        source_format: null,
        sort_order: body.sortOrder ?? null,
        group_name: body.groupName ?? null,
        status: "configured",
        // Sem autenticação real ainda — autoria fica registrada como "sistema"
        // até existir um usuário logado de verdade (ver correio.md §17, limitação documentada).
        updated_by: "sistema"
      };
    }

    const updated = await updateReportTag(options.database, tagId, patch);
    return { ok: true, data: updated };
  });

  /**
   * Valida uma expressão Qlik por meio de uma prévia real, sem persistir nada
   * (correio.md §17) — usado pelo modal antes de confirmar a ligação.
   */
  app.post("/api/reports/:id/tags/:tagId/preview-expression", async (request, reply) => {
    if (!allowExpressionTags) {
      return reply.code(403).send({ ok: false, error: "O tipo Expression está desabilitado neste ambiente (ALLOW_EXPRESSION_TAGS)." });
    }
    const { id: reportId, tagId } = z.object({ id: z.coerce.number(), tagId: z.coerce.number() }).parse(request.params);
    const report = await getReportById(options.database, reportId);
    if (!report) {
      return reply.code(404).send({ ok: false, error: `Report com ID ${reportId} não encontrado.` });
    }
    const tag = await getReportTagById(options.database, tagId);
    if (!tag || tag.template_version_id !== report.active_template_version_id) {
      return reply.code(404).send({ ok: false, error: `Tag com ID ${tagId} não encontrada neste report.` });
    }
    const { expression } = previewExpressionBodySchema.parse(request.body);

    const fullApp = await getAppById(options.database, report.app_id);
    if (!fullApp || !fullApp.enabled) {
      return reply.code(400).send({ ok: false, error: "Aplicativo do report não encontrado ou desabilitado." });
    }

    try {
      const result = await evaluateExpression(qlikConfigFromConnection(fullApp.connection), fullApp.qlik_app_id, expression);
      return { ok: true, data: result };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Expressão inválida.";
      return reply.code(400).send({ ok: false, error: message });
    }
  });

  /**
   * Prévia completa da extração (correio.md §27: "Salvar Tags não significa
   * publicar o Report. Depois desta etapa ainda existirá a prévia completa da
   * extração."). Roda a mesma resolução de `/execute` contra o Qlik real, mas
   * não grava arquivo em disco nem cria um registro em `extraction_runs` —
   * é somente leitura, pode ser chamada quantas vezes o operador quiser antes
   * de publicar. A resolução em si vive em `reportExecution.ts`, reaproveitada
   * também pelo `jobExecutor.ts`.
   */
  app.post("/api/reports/:id/preview", async (request, reply) => {
    const { id: reportId } = z.object({ id: z.coerce.number() }).parse(request.params);
    const loaded = await loadReportForExecution(options.database, reportId);
    if ("error" in loaded) {
      return reply.code(loaded.error.code).send({ ok: false, error: loaded.error.error });
    }
    const { report, templateVersion, fullApp } = loaded;

    try {
      const qlikConfig = qlikConfigFromConnection(fullApp.connection);
      const { finalJson, maxGroupRowCount } = await resolveReportJson(
        options.database, qlikConfig, report, templateVersion, fullApp, null
      );
      return { ok: true, data: finalJson, rowCount: maxGroupRowCount };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Erro desconhecido ao gerar a prévia da extração.";
      return reply.code(502).send({ ok: false, error: message });
    }
  });

  app.post("/api/reports/:id/execute", async (request, reply) => {
    const { id: reportId } = z.object({ id: z.coerce.number() }).parse(request.params);
    const loaded = await loadReportForExecution(options.database, reportId);
    if ("error" in loaded) {
      return reply.code(loaded.error.code).send({ ok: false, error: loaded.error.error });
    }
    const { report, templateVersion, fullApp } = loaded;

    let runId: number | null = null;
    try {
      // 1. Inicia o registro da execução
      const runResult = await options.database.query<{ id: number }>(
        `insert into extraction_runs (app_id, qlik_app_id, kind, status)
         values ($1, $2, $3, $4) returning id`,
        [report.app_id, fullApp.qlik_app_id, "report_execution", "running"]
      );
      runId = runResult.rows[0].id;

      const qlikConfig = qlikConfigFromConnection(fullApp.connection);
      const { finalJson, maxGroupRowCount } = await resolveReportJson(
        options.database, qlikConfig, report, templateVersion, fullApp, runId
      );

      // 2. Persiste o resultado final
      const outputDir = options.extractor.outputDir;
      const outputFile = join(outputDir, `report-${report.id}-run-${runId}.json`);
      await writeFile(outputFile, JSON.stringify(finalJson, null, 2), "utf-8");

      // 3. Finaliza a execução com sucesso
      await options.database.query(
        "update extraction_runs set status = $2, row_count = $3 where id = $1",
        [runId, "success", maxGroupRowCount]
      );

      return { ok: true, status: "success", runId };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Erro desconhecido durante a execução do report.";
      if (runId) {
        await options.database.query(
          "update extraction_runs set status = $2, error_message = $3 where id = $1",
          [runId, "error", message]
        );
      }
      return reply.code(500).send({ ok: false, error: message, runId });
    }
  });

  /**
   * Catálogo por tipo de origem (correio.md §14-16, §25) — usado pelo select
   * pesquisável do modal de ligação de Tags. `appId` é sempre o ID interno
   * (tabela `apps`), nunca o Application ID do Qlik vindo direto do frontend,
   * então não é possível acessar o catálogo de outra aplicação trocando o ID.
   */
  async function loadCatalogApp(appId: number) {
    const fullApp = await getAppById(options.database, appId);
    if (!fullApp || !fullApp.enabled) return null;
    return fullApp;
  }

  app.get("/api/apps/:appId/catalog/fields", async (request, reply) => {
    const { appId } = z.object({ appId: z.coerce.number() }).parse(request.params);
    const { q } = catalogQuerySchema.parse(request.query);
    const fullApp = await loadCatalogApp(appId);
    if (!fullApp) {
      return reply.code(404).send({ ok: false, error: `Aplicativo com ID ${appId} não encontrado ou desabilitado.` });
    }
    const data = await getFieldList(qlikConfigFromConnection(fullApp.connection), fullApp.qlik_app_id, { q });
    return { ok: true, data: data.slice(0, 500) };
  });

  app.get("/api/apps/:appId/catalog/dimensions", async (request, reply) => {
    const { appId } = z.object({ appId: z.coerce.number() }).parse(request.params);
    const { q } = catalogQuerySchema.parse(request.query);
    const fullApp = await loadCatalogApp(appId);
    if (!fullApp) {
      return reply.code(404).send({ ok: false, error: `Aplicativo com ID ${appId} não encontrado ou desabilitado.` });
    }
    const data = await getMasterDimensions(qlikConfigFromConnection(fullApp.connection), fullApp.qlik_app_id, { q });
    return { ok: true, data: data.slice(0, 500) };
  });

  app.get("/api/apps/:appId/catalog/measures", async (request, reply) => {
    const { appId } = z.object({ appId: z.coerce.number() }).parse(request.params);
    const { q } = catalogQuerySchema.parse(request.query);
    const fullApp = await loadCatalogApp(appId);
    if (!fullApp) {
      return reply.code(404).send({ ok: false, error: `Aplicativo com ID ${appId} não encontrado ou desabilitado.` });
    }
    const data = await getMasterMeasures(qlikConfigFromConnection(fullApp.connection), fullApp.qlik_app_id, { q });
    return { ok: true, data: data.slice(0, 500) };
  });

  app.get("/api/apps/:appId/catalog/application-values", async (request, reply) => {
    const { appId } = z.object({ appId: z.coerce.number() }).parse(request.params);
    const fullApp = await loadCatalogApp(appId);
    if (!fullApp) {
      return reply.code(404).send({ ok: false, error: `Aplicativo com ID ${appId} não encontrado ou desabilitado.` });
    }
    return { ok: true, data: APPLICATION_VALUE_OPTIONS };
  });

  app.get("/api/connections/:id/apps", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const apps = await listAppsByConnection(options.database, id);
    return { ok: true, data: apps };
  });

  /**
   * Cadastro manual de um único aplicativo (tela de configuração): o operador
   * informa o Application ID, o backend confirma que o app existe e pode ser
   * aberto no Qlik antes de persistir — nunca cadastra silenciosamente.
   */
  app.post("/api/connections/:id/apps", async (request, reply) => {
    const { id: connectionId } = z.object({ id: z.coerce.number() }).parse(request.params);
    const parsedBody = addAppBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      return reply.code(400).send({ ok: false, error: parsedBody.error.issues.map((i) => i.message).join("; ") });
    }
    const { qlik_app_id: qlikAppId } = parsedBody.data;

    const connection = await getConnectionById(options.database, connectionId);
    if (!connection || !connection.enabled) {
      return reply.code(404).send({ ok: false, error: `Conexão com ID ${connectionId} não encontrada ou desabilitada.` });
    }

    let appInfo: { name: string };
    try {
      appInfo = await getAppInfo(qlikConfigFromConnection(connection), qlikAppId);
    } catch {
      return reply.code(502).send({
        ok: false,
        error: "Não foi possível localizar ou abrir esta aplicação no Qlik Sense."
      });
    }

    try {
      const app = await createApp(options.database, connectionId, { qlik_app_id: qlikAppId, name: appInfo.name });
      return reply.code(201).send({ ok: true, status: "app_added", data: app });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "23505") {
        return reply.code(409).send({ ok: false, error: "Esta aplicação já está cadastrada para esta conexão." });
      }
      const message = error instanceof Error ? error.message : "Erro ao cadastrar aplicação.";
      return reply.code(400).send({ ok: false, error: message });
    }
  });

  /**
   * Remove um aplicativo. Se houver dependência (ex.: Report referenciando o
   * app), a exclusão física é bloqueada pela FK e o app é apenas desativado —
   * o histórico de extrações nunca é apagado.
   */
  app.delete("/api/apps/:id", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const app = await getAppRowById(options.database, id);
    if (!app) {
      return reply.code(404).send({ ok: false, error: `Aplicação com ID ${id} não encontrada.` });
    }

    const result = await deleteOrDisableApp(options.database, id);
    return {
      ok: true,
      status: result.deleted ? "deleted" : "disabled",
      message: result.deleted
        ? "Aplicação removida."
        : "Esta aplicação está em uso por um Report e não pode ser excluída — foi apenas desativada."
    };
  });

  app.post("/api/connections/:id/apps/sync", async (request, reply) => {
    try {
      const { id: connectionId } = z.object({ id: z.coerce.number() }).parse(request.params);

      const connection = await getConnectionById(options.database, connectionId);
      if (!connection || !connection.enabled) {
        return reply.code(404).send({ ok: false, error: `Conexão com ID ${connectionId} não encontrada ou desabilitada.` });
      }

      const qlikConfig: ExtractorConfig["qlik"] = qlikConfigFromConnection(connection);

      const appList = await getAppList(qlikConfig);

      const result = await options.database.transaction(async (client) => {
        return syncApps(client, connectionId, appList);
      });

      return { ok: true, status: "synced", ...result };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Erro ao sincronizar aplicativos";
      return reply.code(502).send({ ok: false, status: "error", error: message });
    }
  });

  // ---------------------------------------------------------------------
  // Jobs (correio.md módulo 2): configuração operacional de um Report.
  // ---------------------------------------------------------------------

  app.get("/api/jobs", async () => ({ ok: true, data: await listJobs(options.database) }));

  app.get("/api/jobs/:id", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const job = await getJobById(options.database, id);
    if (!job) return reply.code(404).send({ ok: false, error: `Job com ID ${id} não encontrado.` });
    const parameters = await listJobParameters(options.database, id);
    return { ok: true, data: { ...job, parameters } };
  });

  app.post("/api/jobs", async (request, reply) => {
    const body = jobBodySchema.parse(request.body);
    const report = await getReportById(options.database, body.reportId);
    if (!report) {
      return reply.code(400).send({ ok: false, error: `Report com ID ${body.reportId} não encontrado.` });
    }
    const job = await createJob(options.database, {
      name: body.name,
      description: body.description ?? null,
      report_id: body.reportId,
      status: body.status,
      destination_type: body.destinationType,
      output_filename_mode: body.outputFilenameMode,
      output_filename: body.outputFilename ?? null,
      output_directory: body.outputDirectory ?? null,
      protect_output_file: body.protectOutputFile,
      key_event_check_expression: body.keyEventCheckExpression ?? null,
      pg_schema: body.pgSchema ?? null,
      pg_table: body.pgTable ?? null,
      pg_persist_strategy: body.pgPersistStrategy ?? null,
      pg_upsert_keys: body.pgUpsertKeys ?? null,
      pg_batch_size: body.pgBatchSize,
      max_retries: body.maxRetries,
      retry_interval_ms: body.retryIntervalMs,
      timeout_ms: body.timeoutMs,
      concurrency_policy: body.concurrencyPolicy
    });
    if (body.parameters) {
      await replaceJobParameters(
        options.database,
        job.id,
        body.parameters.map((p, index) => ({
          field_name: p.fieldName,
          value_mode: p.valueMode,
          fixed_value: p.fixedValue ?? null,
          computed_kind: p.computedKind ?? null,
          sort_order: p.sortOrder ?? index
        }))
      );
    }
    return reply.code(201).send({ ok: true, data: job });
  });

  app.put("/api/jobs/:id", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const body = jobBodySchema.partial().parse(request.body);
    if (body.reportId !== undefined) {
      const report = await getReportById(options.database, body.reportId);
      if (!report) {
        return reply.code(400).send({ ok: false, error: `Report com ID ${body.reportId} não encontrado.` });
      }
    }
    const job = await updateJob(options.database, id, {
      name: body.name,
      description: body.description,
      report_id: body.reportId,
      status: body.status,
      destination_type: body.destinationType,
      output_filename_mode: body.outputFilenameMode,
      output_filename: body.outputFilename,
      output_directory: body.outputDirectory,
      protect_output_file: body.protectOutputFile,
      key_event_check_expression: body.keyEventCheckExpression,
      pg_schema: body.pgSchema,
      pg_table: body.pgTable,
      pg_persist_strategy: body.pgPersistStrategy,
      pg_upsert_keys: body.pgUpsertKeys,
      pg_batch_size: body.pgBatchSize,
      max_retries: body.maxRetries,
      retry_interval_ms: body.retryIntervalMs,
      timeout_ms: body.timeoutMs,
      concurrency_policy: body.concurrencyPolicy
    });
    if (!job) return reply.code(404).send({ ok: false, error: `Job com ID ${id} não encontrado.` });
    if (body.parameters) {
      await replaceJobParameters(
        options.database,
        job.id,
        body.parameters.map((p, index) => ({
          field_name: p.fieldName,
          value_mode: p.valueMode,
          fixed_value: p.fixedValue ?? null,
          computed_kind: p.computedKind ?? null,
          sort_order: p.sortOrder ?? index
        }))
      );
    }
    return { ok: true, data: job };
  });

  app.put("/api/jobs/:id/status", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const { status } = z.object({ status: jobStatusSchema }).parse(request.body);
    const job = await getJobById(options.database, id);
    if (!job) return reply.code(404).send({ ok: false, error: `Job com ID ${id} não encontrado.` });
    await setJobStatus(options.database, id, status);
    return { ok: true, data: { ...job, status } };
  });

  /**
   * Duplica um Job (correio.md §7 "Lista de Jobs" — ação "duplicar"): copia a
   * configuração e os parâmetros para um novo Job inativo, para o operador
   * revisar antes de ativar.
   */
  app.post("/api/jobs/:id/duplicate", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const job = await getJobById(options.database, id);
    if (!job) return reply.code(404).send({ ok: false, error: `Job com ID ${id} não encontrado.` });
    const parameters = await listJobParameters(options.database, id);

    const copy = await createJob(options.database, {
      ...job,
      name: `${job.name} (cópia)`,
      status: "inactive"
    });
    if (parameters.length > 0) {
      await replaceJobParameters(
        options.database,
        copy.id,
        parameters.map((p) => ({
          field_name: p.field_name,
          value_mode: p.value_mode,
          fixed_value: p.fixed_value,
          computed_kind: p.computed_kind,
          sort_order: p.sort_order
        }))
      );
    }
    return reply.code(201).send({ ok: true, data: copy });
  });

  app.delete("/api/jobs/:id", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const job = await getJobById(options.database, id);
    if (!job) return reply.code(404).send({ ok: false, error: `Job com ID ${id} não encontrado.` });
    const result = await deleteOrDisableJob(options.database, id);
    return {
      ok: true,
      status: result.deleted ? "deleted" : "disabled",
      message: result.deleted
        ? "Job removido."
        : "Este Job tem histórico de execuções ou está associado a uma Task e não pode ser excluído — foi apenas desativado."
    };
  });

  /**
   * Execução manual de um Job (correio.md §2 "Execução manual" — botão
   * "Executar agora"). Usa exatamente o mesmo `runJob` que o scheduler chama
   * para execuções agendadas.
   */
  app.post("/api/jobs/:id/execute", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const body = jobExecuteBodySchema.parse(request.body) ?? {};
    try {
      const execution = await runJob(runJobCtx, id, {
        triggerType: "manual",
        startedBy: "operador",
        manualOverrides: body.manualOverrides
      });
      return { ok: true, data: execution };
    } catch (error) {
      if (error instanceof JobExecutionRejectedError) {
        return reply.code(409).send({ ok: false, error: error.message });
      }
      const message = error instanceof Error ? error.message : "Erro ao executar o Job.";
      return reply.code(500).send({ ok: false, error: message });
    }
  });

  // ---------------------------------------------------------------------
  // Tasks (correio.md módulo 3): dispara um ou mais Jobs, manualmente ou
  // por agendamento.
  // ---------------------------------------------------------------------

  app.get("/api/tasks", async () => ({ ok: true, data: await listTasks(options.database) }));

  app.get("/api/tasks/:id", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const task = await getTaskById(options.database, id);
    if (!task) return reply.code(404).send({ ok: false, error: `Task com ID ${id} não encontrada.` });
    const jobs = await listTaskJobs(options.database, id);
    return { ok: true, data: { ...task, jobs } };
  });

  app.post("/api/tasks", async (request, reply) => {
    const body = taskBodySchema.parse(request.body);
    if (body.triggerType === "after_task" && !body.afterTaskId) {
      return reply.code(400).send({ ok: false, error: "Selecione a Task que deve preceder esta." });
    }
    const task = await createTask(options.database, {
      name: body.name,
      description: body.description ?? null,
      status: body.status,
      trigger_type: body.triggerType,
      timezone: body.timezone,
      starts_at: body.startsAt ?? null,
      ends_at: body.endsAt ?? null,
      interval_seconds: body.intervalSeconds ?? null,
      days_of_week: body.daysOfWeek ?? null,
      time_of_day: body.timeOfDay ?? null,
      cron_expression: body.cronExpression ?? null,
      execution_mode: body.executionMode,
      failure_policy: body.failurePolicy,
      after_task_id: body.triggerType === "after_task" ? body.afterTaskId ?? null : null,
      run_on_parent_failure: body.runOnParentFailure
    });
    if (body.jobIds) {
      await replaceTaskJobs(options.database, task.id, body.jobIds.map((jobId, index) => ({ job_id: jobId, sort_order: index })));
    }
    const nextRunAt = computeNextRun(task, new Date());
    await updateTask(options.database, task.id, { next_run_at: nextRunAt });
    return reply.code(201).send({ ok: true, data: { ...task, next_run_at: nextRunAt } });
  });

  app.put("/api/tasks/:id", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const body = taskBodySchema.partial().parse(request.body);
    if (body.triggerType === "after_task" && !body.afterTaskId) {
      return reply.code(400).send({ ok: false, error: "Selecione a Task que deve preceder esta." });
    }
    if (body.afterTaskId === id) {
      return reply.code(400).send({ ok: false, error: "Uma Task não pode ser encadeada após ela mesma." });
    }
    let task = await updateTask(options.database, id, {
      name: body.name,
      description: body.description,
      status: body.status,
      trigger_type: body.triggerType,
      timezone: body.timezone,
      starts_at: body.startsAt,
      ends_at: body.endsAt,
      interval_seconds: body.intervalSeconds,
      days_of_week: body.daysOfWeek,
      time_of_day: body.timeOfDay,
      cron_expression: body.cronExpression,
      execution_mode: body.executionMode,
      failure_policy: body.failurePolicy,
      // Ao trocar para outro tipo de disparo, limpa o encadeamento; ao trocar
      // para "after_task", usa a Task selecionada; sem mudar o tipo, mantém.
      after_task_id:
        body.triggerType === undefined ? body.afterTaskId : body.triggerType === "after_task" ? body.afterTaskId ?? null : null,
      run_on_parent_failure: body.runOnParentFailure
    });
    if (!task) return reply.code(404).send({ ok: false, error: `Task com ID ${id} não encontrada.` });
    if (body.jobIds) {
      await replaceTaskJobs(options.database, id, body.jobIds.map((jobId, index) => ({ job_id: jobId, sort_order: index })));
    }
    // Recalcula a próxima execução sempre que o agendamento pode ter mudado.
    const nextRunAt = computeNextRun(task, new Date());
    task = await updateTask(options.database, id, { next_run_at: nextRunAt });
    return { ok: true, data: task };
  });

  app.put("/api/tasks/:id/status", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const { status } = z.object({ status: taskStatusSchema }).parse(request.body);
    let task = await getTaskById(options.database, id);
    if (!task) return reply.code(404).send({ ok: false, error: `Task com ID ${id} não encontrada.` });
    await setTaskStatus(options.database, id, status);
    // Reativar recalcula a agenda a partir de agora, para não disparar em
    // rajada execuções que ficaram para trás enquanto estava pausada/inativa.
    if (status === "active") {
      const nextRunAt = computeNextRun({ ...task, status }, new Date());
      await updateTask(options.database, id, { next_run_at: nextRunAt });
    }
    task = await getTaskById(options.database, id);
    return { ok: true, data: task };
  });

  app.delete("/api/tasks/:id", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const task = await getTaskById(options.database, id);
    if (!task) return reply.code(404).send({ ok: false, error: `Task com ID ${id} não encontrada.` });
    const result = await deleteOrDisableTask(options.database, id);
    return {
      ok: true,
      status: result.deleted ? "deleted" : "disabled",
      message: result.deleted
        ? "Task removida."
        : "Esta Task tem histórico de execuções e não pode ser excluída — foi apenas desativada."
    };
  });

  /**
   * Execução manual de uma Task (correio.md §3 "Execução manual da Task"):
   * dispara todos os Jobs associados, respeitando ordem, modo
   * sequencial/paralelo e política de falhas — mesmo `runTaskExecution` que
   * o scheduler usa para disparos agendados.
   */
  app.post("/api/tasks/:id/execute", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const task = await getTaskById(options.database, id);
    if (!task) return reply.code(404).send({ ok: false, error: `Task com ID ${id} não encontrada.` });
    await runTaskExecution(runJobCtx, task, "manual");
    const executions = await listTaskExecutions(options.database, id);
    return { ok: true, data: executions[0] ?? null };
  });

  // ---------------------------------------------------------------------
  // Histórico de execuções (correio.md módulo 4 / §7 "Histórico").
  // ---------------------------------------------------------------------

  app.get("/api/job-executions", async (request) => {
    const query = jobExecutionQuerySchema.parse(request.query);
    const result = await listJobExecutions(options.database, query);
    return { ok: true, data: result.rows, total: result.total, page: result.page, pageSize: result.pageSize };
  });

  app.get("/api/job-executions/:id", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const execution = await getJobExecutionById(options.database, id);
    if (!execution) return reply.code(404).send({ ok: false, error: `Execução com ID ${id} não encontrada.` });
    const logs = await listJobExecutionLogs(options.database, id);
    return { ok: true, data: { ...execution, logs } };
  });

  app.get("/api/task-executions", async (request) => {
    const { taskId } = z.object({ taskId: z.coerce.number().optional() }).parse(request.query);
    const data = await listTaskExecutions(options.database, taskId);
    return { ok: true, data };
  });

  app.get("/api/task-executions/:id", async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number() }).parse(request.params);
    const execution = await getTaskExecutionById(options.database, id);
    if (!execution) return reply.code(404).send({ ok: false, error: `Execução com ID ${id} não encontrada.` });
    return { ok: true, data: execution };
  });

  return app;
}
