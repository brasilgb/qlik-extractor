import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database, DbClient } from "../src/database.js";

const FIELD_CATALOG = [{ id: "Filial", name: "Filial" }];

// Duas linhas fixas — usadas pelo grupo "FILIAIS" do template de teste.
vi.mock("../src/qlik.js", async () => {
  const actual = await vi.importActual<typeof import("../src/qlik.js")>("../src/qlik.js");
  return {
    ...actual,
    withQlikDoc: vi.fn(async (_config: unknown, _appId: string, run: (doc: unknown) => Promise<unknown>) => {
      const doc = {
        createSessionObject: vi.fn(async (definition: { qHyperCubeDef?: { qDimensions: unknown[]; qMeasures: unknown[] } }) => {
          const width = (definition.qHyperCubeDef?.qDimensions.length ?? 0) + (definition.qHyperCubeDef?.qMeasures.length ?? 0);
          return {
            id: "session-1",
            getLayout: async () => ({
              qHyperCube: {
                qDataPages: [
                  {
                    qMatrix: [
                      Array.from({ length: width }, (_, i) => (i === 0 ? { qNum: null, qText: "Lajeado" } : { qNum: 225307.59, qText: "225307,59" }))
                    ]
                  }
                ]
              }
            })
          };
        }),
        destroySessionObject: vi.fn(async () => true),
        getField: vi.fn(async (_name: string) => ({
          selectValues: vi.fn(async () => true),
          clear: vi.fn(async () => true)
        })),
        clearAll: vi.fn(async () => undefined)
      };
      return run(doc);
    }),
    getFieldList: vi.fn(async () => FIELD_CATALOG)
  };
});

const { runJob, JobExecutionRejectedError } = await import("../src/jobExecutor.js");

interface Row {
  [key: string]: unknown;
}

function jobsMemoryDatabase() {
  const jobs = new Map<number, Row>();
  const jobParameters = new Map<number, Row>();
  const jobExecutions = new Map<number, Row>();
  const jobExecutionLogs: Row[] = [];
  let nextExecutionId = 1;
  let nextLogId = 1;

  const app = {
    id: 1,
    connection_id: 1,
    qlik_app_id: "app-1",
    name: "App 1",
    enabled: true,
    connection: {
      id: 1,
      host: "qlik.local",
      port: 4747,
      virtual_proxy: null,
      cert_path: "/certs",
      server_name: "SRV",
      user_directory: "INTERNAL",
      user_id: "sa"
    }
  };

  const report = {
    id: 1,
    name: "Faturamento",
    slug: "faturamento",
    description: null,
    connection_id: 1,
    app_id: 1,
    active_template_version_id: 1,
    status: "valid",
    default_page_size: null,
    retain_raw_json: false,
    created_by: null,
    created_at: new Date(),
    updated_at: new Date(),
    published_at: null
  };

  const templateVersion = {
    id: 1,
    report_id: 1,
    version: 1,
    template_name: "Faturamento",
    original_file_name: "t.json",
    original_json: { filiais: [{ nome: "#nomeFilial", faturamento: "#valorFaturamento" }] },
    canonical_json: null,
    schema_version: 1,
    validation_errors: null,
    is_legacy: false,
    sha256: "abc",
    created_at: new Date()
  };

  const reportTags = [
    {
      id: 1,
      template_version_id: 1,
      tag: "#nomeFilial",
      occurrence_count: 1,
      first_json_path: "$.filiais[*].nome",
      template_order: 0,
      source_type: "field",
      source_id: "Filial",
      source_label: "Filial",
      source_library_id: null,
      source_expression: null,
      source_format: null,
      sort_order: 0,
      group_name: "FILIAIS",
      status: "configured",
      updated_by: null,
      created_at: new Date(),
      updated_at: new Date()
    },
    {
      id: 2,
      template_version_id: 1,
      tag: "#valorFaturamento",
      occurrence_count: 1,
      first_json_path: "$.filiais[*].faturamento",
      template_order: 1,
      source_type: "measure",
      source_id: null,
      source_label: "Faturamento",
      source_library_id: "meas-1",
      source_expression: null,
      source_format: null,
      sort_order: 1,
      group_name: "FILIAIS",
      status: "configured",
      updated_by: null,
      created_at: new Date(),
      updated_at: new Date()
    }
  ];

  function setJob(row: Row) {
    jobs.set(row.id as number, row);
  }

  const client: DbClient = {
    async query<T>(sql: string, params: unknown[] = []) {
      const s = sql.trim().toLowerCase().replace(/\s+/g, " ");

      if (s.startsWith("select * from jobs where id")) {
        const row = jobs.get(params[0] as number);
        return { rows: row ? [row as T] : [] };
      }
      if (s.startsWith("select * from reports where id")) {
        return { rows: params[0] === report.id ? [report as T] : [] };
      }
      if (s.startsWith("select * from report_template_versions where id")) {
        return { rows: params[0] === templateVersion.id ? [templateVersion as T] : [] };
      }
      if (s.includes("from apps a") && s.includes("join connections c")) {
        return { rows: params[0] === app.id ? [app as T] : [] };
      }
      if (s.startsWith("select * from report_tags where template_version_id")) {
        return { rows: reportTags as unknown as T[] };
      }
      if (s.startsWith("select * from job_parameters where job_id")) {
        const rows = [...jobParameters.values()].filter((p) => p.job_id === params[0]);
        return { rows: rows as T[] };
      }
      if (s.startsWith("select 1 from job_executions where job_id") && s.includes("running")) {
        const running = [...jobExecutions.values()].some((e) => e.job_id === params[0] && e.status === "running");
        return { rows: running ? [{} as T] : [] };
      }
      if (s.startsWith("select * from job_executions where job_id") && s.includes("success")) {
        const rows = [...jobExecutions.values()]
          .filter((e) => e.job_id === params[0] && e.status === "success")
          .sort((a, b) => (b.created_at as Date).getTime() - (a.created_at as Date).getTime());
        return { rows: rows.slice(0, 1) as T[] };
      }
      if (s.startsWith("insert into job_executions")) {
        const id = nextExecutionId++;
        const row: Row = {
          id,
          task_execution_id: params[0] ?? null,
          job_id: params[1],
          report_id: params[2],
          started_by: params[3] ?? null,
          trigger_type: params[4],
          status: "running",
          started_at: new Date(),
          finished_at: null,
          parameters_resolved: null,
          rows_read: null,
          rows_transformed: null,
          rows_written: null,
          rows_rejected: null,
          output_file: null,
          pg_destination: null,
          attempt_number: params[5] ?? 1,
          error_message: null,
          result_summary: null,
          created_at: new Date()
        };
        jobExecutions.set(id, row);
        return { rows: [row as T] };
      }
      if (s.startsWith("update job_executions set")) {
        const row = jobExecutions.get(params[0] as number);
        if (row) {
          Object.assign(row, {
            status: params[1],
            finished_at: params[2] ?? row.finished_at,
            parameters_resolved: params[3] ? JSON.parse(params[3] as string) : row.parameters_resolved,
            rows_read: params[4] ?? row.rows_read,
            rows_transformed: params[5] ?? row.rows_transformed,
            rows_written: params[6] ?? row.rows_written,
            rows_rejected: params[7] ?? row.rows_rejected,
            output_file: params[8] ?? row.output_file,
            pg_destination: params[9] ?? row.pg_destination,
            error_message: params[10] ?? row.error_message,
            result_summary: params[11] ?? row.result_summary
          });
        }
        return { rows: [] };
      }
      if (s.startsWith("insert into job_execution_logs")) {
        jobExecutionLogs.push({ id: nextLogId++, job_execution_id: params[0], step: params[1], level: params[2], message: params[3] });
        return { rows: [] };
      }

      return { rows: [] as T[] };
    }
  };

  const database: Database = {
    query: client.query,
    transaction: async (run) => run(client),
    close: async () => undefined
  };

  return { database, setJob, jobExecutions, jobExecutionLogs };
}

describe("runJob", () => {
  let outputDir: string;

  beforeEach(() => {
    outputDir = mkdtempSync(path.join(tmpdir(), "qlik-extractor-jobtest-"));
  });

  afterEach(() => {
    rmSync(outputDir, { recursive: true, force: true });
  });

  function baseJob(overrides: Row = {}): Row {
    return {
      id: 1,
      name: "Job de teste",
      description: null,
      report_id: 1,
      status: "active",
      destination_type: "file",
      output_filename_mode: "custom",
      output_filename: "saida.json",
      output_directory: null,
      protect_output_file: false,
      key_event_check_expression: null,
      pg_schema: null,
      pg_table: null,
      pg_persist_strategy: null,
      pg_upsert_keys: null,
      pg_batch_size: 500,
      max_retries: 0,
      retry_interval_ms: 0,
      timeout_ms: 5000,
      concurrency_policy: "reject",
      created_at: new Date(),
      updated_at: new Date(),
      ...overrides
    };
  }

  it("executa o Job, resolve as Tags contra o Qlik e grava o arquivo JSON", async () => {
    const { database, setJob } = jobsMemoryDatabase();
    setJob(baseJob());

    const execution = await runJob({ database, outputDir, allowedDestinations: new Set() }, 1, { triggerType: "manual" });

    expect(execution.status).toBe("success");
    const written = JSON.parse(readFileSync(path.join(outputDir, "saida.json"), "utf-8"));
    expect(written).toEqual({ filiais: [{ nome: "Lajeado", faturamento: 225307.59 }] });
  });

  it("recusa uma nova execução quando já existe uma 'running' e a política é 'reject'", async () => {
    const { database, setJob, jobExecutions } = jobsMemoryDatabase();
    setJob(baseJob());
    jobExecutions.set(99, { id: 99, job_id: 1, status: "running", created_at: new Date() });

    await expect(runJob({ database, outputDir, allowedDestinations: new Set() }, 1, { triggerType: "manual" })).rejects.toThrow(
      JobExecutionRejectedError
    );
  });

  it("permite execução concorrente quando a política é 'allow'", async () => {
    const { database, setJob, jobExecutions } = jobsMemoryDatabase();
    setJob(baseJob({ concurrency_policy: "allow" }));
    jobExecutions.set(99, { id: 99, job_id: 1, status: "running", created_at: new Date() });

    const execution = await runJob({ database, outputDir, allowedDestinations: new Set() }, 1, { triggerType: "manual" });
    expect(execution.status).toBe("success");
  });

  it("Job inativo não pode ser executado", async () => {
    const { database, setJob } = jobsMemoryDatabase();
    setJob(baseJob({ status: "inactive" }));

    await expect(runJob({ database, outputDir, allowedDestinations: new Set() }, 1, { triggerType: "manual" })).rejects.toThrow(
      /inativo/
    );
  });

  it("usa o nome de arquivo padrão quando output_filename_mode é 'default'", async () => {
    const { database, setJob } = jobsMemoryDatabase();
    setJob(baseJob({ output_filename_mode: "default", output_filename: null }));

    const execution = await runJob({ database, outputDir, allowedDestinations: new Set() }, 1, { triggerType: "manual" });
    expect(readFileSync(path.join(outputDir, `job-1-run-${execution.id}.json`), "utf-8")).toBeTruthy();
  });

  it("rejeita um output_directory que tente escapar do OUTPUT_DIR sancionado", async () => {
    const { database, setJob } = jobsMemoryDatabase();
    setJob(baseJob({ output_directory: "../../etc" }));

    await expect(runJob({ database, outputDir, allowedDestinations: new Set() }, 1, { triggerType: "manual" })).rejects.toThrow(
      /diretório de saída inválido/i
    );
  });

  it("grava logs de execução por etapa", async () => {
    const { database, setJob, jobExecutionLogs } = jobsMemoryDatabase();
    setJob(baseJob());

    await runJob({ database, outputDir, allowedDestinations: new Set() }, 1, { triggerType: "manual" });
    const steps = jobExecutionLogs.map((l) => l.step);
    expect(steps).toEqual(expect.arrayContaining(["validation", "connect", "transform", "file", "finish"]));
  });
});
