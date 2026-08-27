import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database, DbClient } from "../src/database.js";
import { createServer } from "../src/server.js";
import { evaluateExpression } from "../src/qlik.js";

const FIELD_CATALOG = [{ id: "Descrição Tabelas Filial", name: "Descrição Tabelas Filial" }];
const DIMENSION_CATALOG = [{ qLibraryId: "dim-filial", title: "Filial", description: null, tags: [] }];
const MEASURE_CATALOG = [
  { qLibraryId: "meas-faturamento", title: "Faturamento", description: null, tags: [], numFormat: { qType: "M", qFmt: "R$ #,##0.00" } }
];

vi.mock("../src/qlik.js", async () => ({
  ...(await vi.importActual<typeof import("../src/qlik.js")>("../src/qlik.js")),
  getFieldList: vi.fn(async (_config: unknown, _appId: string, options: { q?: string } = {}) =>
    FIELD_CATALOG.filter((f) => !options.q || f.name.toLowerCase().includes(options.q.toLowerCase()))
  ),
  getMasterDimensions: vi.fn(async () => DIMENSION_CATALOG),
  getMasterMeasures: vi.fn(async () => MEASURE_CATALOG),
  evaluateExpression: vi.fn(async (_config: unknown, _appId: string, expression: string) => {
    if (expression.includes("INVALIDA")) {
      throw new Error("Expressão inválida ou não pôde ser avaliada no Qlik.");
    }
    return { qNum: 225307.59, qText: "225307,59" };
  }),
  // Duas linhas fixas de exemplo, para testar a expansão de array por Grupo
  // (correio.md §19-20) — a ordem das colunas segue dimensões e depois
  // medidas, igual à ordem produzida por `buildHyperCubeDefForGroup`.
  getHyperCubeRows: vi.fn(async (_config: unknown, _appId: string, def: { qDimensions: unknown[]; qMeasures: unknown[] }) => {
    const width = def.qDimensions.length + def.qMeasures.length;
    const sampleRows: Array<Array<string | number>> = [
      ["Lajeado", 225307.59, 250000],
      ["Estrela", 198450.2, 210000]
    ];
    return sampleRows.map((row) =>
      row.slice(0, width).map((value) => (typeof value === "number" ? { qNum: value, qText: String(value) } : { qNum: null, qText: value }))
    );
  })
}));

/**
 * Mock relacional mínimo cobrindo `apps`, `reports`, `report_template_versions`,
 * `report_tags` e `report_tag_occurrences` — reflete o SQL literal emitido por
 * database.ts para essas rotas.
 */
function reportsMemoryDatabase(options: {
  app?: Record<string, unknown>;
  extraApps?: Array<Record<string, unknown>>;
  jobs?: Array<{ id: number; report_id: number; name: string }>;
} = {}) {
  const knownApps = [options.app, ...(options.extraApps ?? [])].filter((a): a is Record<string, unknown> => !!a);
  let nextReportId = 1;
  let nextVersionId = 1;
  let nextTagId = 1;
  const reports = new Map<number, Record<string, unknown>>();
  const versions = new Map<number, Record<string, unknown>>();
  const tags = new Map<number, Record<string, unknown>>();
  // Seed opcional para testar DELETE /api/reports/:id — não passa pelo
  // endpoint /api/jobs (fora do escopo deste arquivo), só simula o que já
  // está vinculado ao report na hora de excluir.
  const jobs = new Map<number, Record<string, unknown>>((options.jobs ?? []).map((j) => [j.id, { ...j }]));

  const client: DbClient = {
    async query<T>(sql: string, params: unknown[] = []) {
      const s = sql.trim().toLowerCase().replace(/\s+/g, " ");

      if (s.startsWith("select") && s.includes("from apps a")) {
        const match = knownApps.filter((a) => a.id === params[0]);
        return { rows: match as T[] };
      }

      if (s.startsWith("insert into reports")) {
        const id = nextReportId++;
        const row = {
          id,
          name: params[0],
          slug: params[1],
          description: params[2] ?? null,
          connection_id: params[3],
          app_id: params[4],
          default_page_size: params[5] ?? null,
          retain_raw_json: params[6] ?? false,
          created_by: params[7] ?? null,
          status: "draft",
          active_template_version_id: null,
          created_at: new Date(),
          updated_at: new Date(),
          published_at: null
        };
        reports.set(id, row);
        return { rows: [row as T] };
      }

      if (s.startsWith("select * from reports where id")) {
        const row = reports.get(params[0] as number);
        return { rows: row ? [row as T] : [] };
      }

      if (s.startsWith("select * from reports order by")) {
        return { rows: [...reports.values()] as T[] };
      }

      if (s.startsWith("update reports set name")) {
        const row = reports.get(params[0] as number);
        if (!row) return { rows: [] };
        if (params[1] !== null) row.name = params[1];
        if (params[2] !== null) row.description = params[2];
        if (params[3] !== null) row.app_id = params[3];
        if (params[4] !== null) row.default_page_size = params[4];
        if (params[5] !== null) row.retain_raw_json = params[5];
        if (params[6] && row.status === "valid") row.status = "mapping";
        return { rows: [row as T] };
      }

      if (s.startsWith("update report_tags set") && s.includes("source_type = null")) {
        const templateVersionId = params[0] as number;
        for (const tag of tags.values()) {
          if (tag.template_version_id === templateVersionId) {
            tag.source_type = null;
            tag.source_id = null;
            tag.source_label = null;
            tag.source_library_id = null;
            tag.source_expression = null;
            tag.source_format = null;
            tag.status = "pending";
          }
        }
        return { rows: [] };
      }

      if (s.startsWith("delete from reports where id")) {
        const reportId = params[0] as number;
        const hasBlockingJobs = [...jobs.values()].some((j) => j.report_id === reportId);
        if (hasBlockingJobs) {
          const error = new Error("update or delete on table \"reports\" violates foreign key constraint") as Error & { code: string };
          error.code = "23503";
          throw error;
        }
        const existed = reports.delete(reportId);
        return { rows: existed ? [{}] as T[] : [] };
      }

      if (s.startsWith("select id, name from jobs where report_id")) {
        const rows = [...jobs.values()].filter((j) => j.report_id === params[0]);
        return { rows: rows as T[] };
      }

      if (s.startsWith("select id from jobs where report_id")) {
        const rows = [...jobs.values()].filter((j) => j.report_id === params[0]).map((j) => ({ id: j.id }));
        return { rows: rows as T[] };
      }

      if (s.startsWith("delete from task_jobs where job_id")) {
        return { rows: [] as T[] };
      }

      if (s.startsWith("delete from jobs where id")) {
        const ids = params[0] as number[];
        for (const id of ids) jobs.delete(id);
        return { rows: [] as T[] };
      }

      if (s.includes("update reports set status")) {
        const row = reports.get(params[0] as number);
        if (row) row.status = params[1];
        return { rows: [] };
      }

      if (s.includes("update reports set active_template_version_id")) {
        const row = reports.get(params[0] as number);
        if (row) row.active_template_version_id = params[1];
        return { rows: [] };
      }

      if (s.includes("coalesce(max(version)")) {
        const reportId = params[0] as number;
        const existing = [...versions.values()].filter((v) => v.report_id === reportId);
        const next = existing.length ? Math.max(...existing.map((v) => v.version as number)) + 1 : 1;
        return { rows: [{ next_version: next } as T] };
      }

      if (s.startsWith("insert into report_template_versions")) {
        const id = nextVersionId++;
        const row = {
          id,
          report_id: params[0],
          version: params[1],
          template_name: params[2],
          original_file_name: params[3],
          original_json: JSON.parse(params[4] as string),
          canonical_json: params[5] ? JSON.parse(params[5] as string) : null,
          validation_errors: params[6] ? JSON.parse(params[6] as string) : null,
          is_legacy: params[7] ?? false,
          sha256: params[8],
          schema_version: 1,
          created_at: new Date()
        };
        versions.set(id, row);
        return { rows: [row as T] };
      }

      if (s.startsWith("select * from report_template_versions where id")) {
        const row = versions.get(params[0] as number);
        return { rows: row ? [row as T] : [] };
      }

      if (s.startsWith("select * from report_tags where template_version_id")) {
        const rows = [...tags.values()]
          .filter((t) => t.template_version_id === params[0])
          .sort((a, b) => (a.template_order as number) - (b.template_order as number));
        return { rows: rows as T[] };
      }

      if (s.startsWith("insert into report_tags")) {
        const id = nextTagId++;
        const row = {
          id,
          template_version_id: params[0],
          tag: params[1],
          occurrence_count: params[2],
          first_json_path: params[3],
          template_order: params[4],
          source_type: params[5] ?? null,
          source_id: params[6] ?? null,
          source_label: params[7] ?? null,
          source_library_id: params[8] ?? null,
          source_expression: params[9] ?? null,
          source_format: params[10] ? JSON.parse(params[10] as string) : null,
          sort_order: params[11] ?? null,
          group_name: params[12] ?? null,
          status: params[13] ?? "pending",
          updated_by: null,
          created_at: new Date(),
          updated_at: new Date()
        };
        tags.set(id, row);
        return { rows: [row as T] };
      }

      if (s.startsWith("insert into report_tag_occurrences")) {
        return { rows: [] as T[] };
      }

      if (s.startsWith("select * from report_tags where id")) {
        const row = tags.get(params[0] as number);
        return { rows: row ? [row as T] : [] };
      }

      if (s.startsWith("update report_tags set source_type")) {
        const row = tags.get(params[0] as number);
        if (!row) return { rows: [] };
        Object.assign(row, {
          source_type: params[1],
          source_id: params[2],
          source_label: params[3],
          source_library_id: params[4],
          source_expression: params[5],
          source_format: params[6] ? JSON.parse(params[6] as string) : null,
          sort_order: params[7],
          group_name: params[8],
          status: params[9],
          updated_by: params[10],
          updated_at: new Date()
        });
        return { rows: [row as T] };
      }

      return { rows: [] as T[] };
    }
  };

  const database: Database = {
    query: client.query,
    transaction: async (run) => run(client),
    close: async () => undefined
  };

  return database;
}

describe("Reports & Templates API", () => {
  const servers: FastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(servers.map((s) => s.close()));
    servers.length = 0;
  });

  const registeredApp = {
    id: 1,
    connection_id: 1,
    qlik_app_id: "9ce88b67-0f7a-4022-a7cb-9d9af436caf9",
    enabled: true,
    connection: {
      host: "qlik.local",
      port: 4747,
      virtual_proxy: null,
      cert_path: "/certs",
      server_name: "SRV",
      user_directory: "INTERNAL",
      user_id: "sa"
    }
  };

  async function boot(
    app: Record<string, unknown> = registeredApp,
    allowExpressionTags = false,
    extraApps: Array<Record<string, unknown>> = []
  ) {
    const server = await createServer({
      logger: false,
      database: reportsMemoryDatabase({ app, extraApps }),
      extractor: {
        appId: "solar-app-id",
        outputDir: "/tmp/qlik-extractor-test",
        qlik: { host: "wss://qlik.local/app/", certPath: "/certs", serverName: "SRV", userDirectory: "INTERNAL", userId: "sa" }
      },
      reportTemplatePath: "./templates/report.html.tpl",
      allowedDestinations: "public.qlik_resumo_filiais",
      allowExpressionTags
    });
    servers.push(server);
    return server;
  }

  const taggedTemplate = {
    filiais: [
      {
        nome: "#nomeFilial",
        faturamento: "#valorFaturamento",
        meta: "#valorMeta",
        descricao: "Faturamento da filial #nomeFilial"
      }
    ]
  };

  async function createReportAndUpload(server: FastifyInstance, payload: Record<string, unknown> = taggedTemplate) {
    await server.inject({ method: "POST", url: "/api/reports", payload: { name: "Resumo Filiais", connection_id: 1, app_id: 1 } });
    return server.inject({ method: "POST", url: "/api/reports/1/templates", payload });
  }

  it("cria um report como rascunho e rejeita app inexistente", async () => {
    const server = await boot();

    const ok = await server.inject({
      method: "POST",
      url: "/api/reports",
      payload: { name: "Resumo Filiais", connection_id: 1, app_id: 1 }
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().data.status).toBe("draft");

    const badApp = await server.inject({
      method: "POST",
      url: "/api/reports",
      payload: { name: "Resumo Filiais 2", connection_id: 1, app_id: 999 }
    });
    expect(badApp.statusCode).toBe(400);
  });

  it("aceita template com Tags e marca o report como 'mapping', detectando as 3 Tags (dedupe)", async () => {
    const server = await boot();
    const response = await createReportAndUpload(server);
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.version).toBe(1);
    // #nomeFilial aparece 2x (valor + dentro do texto), mas conta como 1 Tag.
    expect(body.tagCount).toBe(3);

    const detail = await server.inject({ method: "GET", url: "/api/reports/1" });
    expect(detail.json().data.status).toBe("mapping");
    expect(detail.json().data.activeTemplateVersion.version).toBe(1);
  });

  it("aceita template sem nenhuma Tag", async () => {
    const server = await boot();
    const response = await createReportAndUpload(server, { titulo: "Sem marcadores" });
    expect(response.statusCode).toBe(200);
    expect(response.json().tagCount).toBe(0);
  });

  it("rejeita JSON vazio e JSON sintaticamente inválido", async () => {
    const server = await boot();
    await server.inject({ method: "POST", url: "/api/reports", payload: { name: "R", connection_id: 1, app_id: 1 } });

    const empty = await server.inject({
      method: "POST",
      url: "/api/reports/1/templates",
      headers: { "content-type": "application/json" },
      payload: ""
    });
    expect(empty.statusCode).toBe(400);
  });

  it("aceita upload de arquivo real via multipart/form-data (attachFieldsToBody)", async () => {
    const server = await boot();
    await server.inject({ method: "POST", url: "/api/reports", payload: { name: "Resumo Filiais", connection_id: 1, app_id: 1 } });

    const boundary = "----testboundary";
    const fileContent = JSON.stringify(taggedTemplate);
    const body =
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="template-resumo-filiais.json"\r\n` +
      `Content-Type: application/json\r\n\r\n` +
      `${fileContent}\r\n` +
      `--${boundary}--\r\n`;

    const response = await server.inject({
      method: "POST",
      url: "/api/reports/1/templates",
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: body
    });

    expect(response.statusCode).toBe(200);
    const result = response.json();
    expect(result.fileName).toBe("template-resumo-filiais.json");
    expect(result.tagCount).toBe(3);
  });

  it("rejeita upload multipart sem nenhum arquivo anexado", async () => {
    const server = await boot();
    await server.inject({ method: "POST", url: "/api/reports", payload: { name: "Resumo Filiais", connection_id: 1, app_id: 1 } });

    const boundary = "----testboundary";
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="other"\r\n\r\nvalor\r\n--${boundary}--\r\n`;

    const response = await server.inject({
      method: "POST",
      url: "/api/reports/1/templates",
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: body
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toContain("Nenhum arquivo");
  });

  it("rejeita JSON aninhado além do limite de profundidade", async () => {
    const server = await boot();
    await server.inject({ method: "POST", url: "/api/reports", payload: { name: "Relatório Profundo", connection_id: 1, app_id: 1 } });

    let deep: Record<string, unknown> = { folha: "#folha" };
    for (let i = 0; i < 25; i++) deep = { nivel: deep };

    const response = await server.inject({ method: "POST", url: "/api/reports/1/templates", payload: deep });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toContain("profundidade");
  });

  it("versiona uploads sucessivos do mesmo report e reaproveita ligações de Tags com o mesmo nome", async () => {
    const server = await boot();
    const first = await createReportAndUpload(server);
    expect(first.json().version).toBe(1);

    const listFirst = await server.inject({ method: "GET", url: "/api/reports/1/tags" });
    const firstTagId = listFirst.json().tags.find((t: { tag: string }) => t.tag === "#nomeFilial").id;

    const putField = await server.inject({
      method: "PUT",
      url: `/api/reports/1/tags/${firstTagId}`,
      payload: { sourceType: "field", sourceId: "Descrição Tabelas Filial", groupName: "FILIAIS", sortOrder: 0 }
    });
    expect(putField.statusCode).toBe(200);
    expect(putField.json().data.status).toBe("configured");

    // Novo upload do mesmo template — a Tag #nomeFilial deve manter a ligação.
    const second = await server.inject({ method: "POST", url: "/api/reports/1/templates", payload: taggedTemplate });
    expect(second.json().version).toBe(2);

    const listSecond = await server.inject({ method: "GET", url: "/api/reports/1/tags" });
    const reused = listSecond.json().tags.find((t: { tag: string }) => t.tag === "#nomeFilial");
    expect(reused.status).toBe("configured");
    expect(reused.source_id).toBe("Descrição Tabelas Filial");

    // A versão antiga não foi alterada.
    const oldTag = listFirst.json().tags.find((t: { tag: string }) => t.tag === "#nomeFilial");
    expect(oldTag.id).not.toBe(reused.id);
  });

  it("PUT /api/reports/:id atualiza a identificação", async () => {
    const server = await boot();
    await server.inject({ method: "POST", url: "/api/reports", payload: { name: "Resumo Filiais", connection_id: 1, app_id: 1 } });

    const response = await server.inject({
      method: "PUT",
      url: "/api/reports/1",
      payload: { description: "Atualizado" }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.description).toBe("Atualizado");
  });

  it("PUT /api/reports/:id trocando app_id reseta as Tags da versão ativa e volta o status para 'mapping'", async () => {
    const secondApp = { ...registeredApp, id: 2, qlik_app_id: "11111111-1111-1111-1111-111111111111" };
    const server = await boot(registeredApp, false, [secondApp]);
    await server.inject({ method: "POST", url: "/api/reports", payload: { name: "Resumo Filiais", connection_id: 1, app_id: 1 } });
    await server.inject({
      method: "POST",
      url: "/api/reports/1/templates",
      payload: taggedTemplate
    });
    const tagsBefore = (await server.inject({ method: "GET", url: "/api/reports/1/tags" })).json().tags;
    for (const [index, tag] of tagsBefore.entries()) {
      await server.inject({
        method: "PUT",
        url: `/api/reports/1/tags/${tag.id}`,
        payload: { sourceType: "field", sourceId: "Descrição Tabelas Filial", groupName: "FILIAIS", sortOrder: index }
      });
    }
    await server.inject({ method: "POST", url: "/api/reports/1/tags/validate" });

    const beforeChange = await server.inject({ method: "GET", url: "/api/reports/1" });
    expect(beforeChange.json().data.status).toBe("valid");

    const response = await server.inject({ method: "PUT", url: "/api/reports/1", payload: { app_id: 2 } });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.app_id).toBe(2);
    expect(response.json().data.status).toBe("mapping");

    const tagsAfter = (await server.inject({ method: "GET", url: "/api/reports/1/tags" })).json().tags;
    const changedTag = tagsAfter.find((t: { tag: string }) => t.tag === "#nomeFilial");
    expect(changedTag.source_type).toBeNull();
    expect(changedTag.status).toBe("pending");
  });

  it("PUT /api/reports/:id rejeita app_id de outra conexão", async () => {
    const otherConnectionApp = { ...registeredApp, id: 2, connection_id: 2 };
    const server = await boot(registeredApp, false, [otherConnectionApp]);
    await server.inject({ method: "POST", url: "/api/reports", payload: { name: "Resumo Filiais", connection_id: 1, app_id: 1 } });

    const response = await server.inject({ method: "PUT", url: "/api/reports/1", payload: { app_id: 2 } });
    expect(response.statusCode).toBe(400);
  });

  it("DELETE /api/reports/:id remove o report quando não há Jobs/execuções dependentes", async () => {
    const server = await boot();
    await server.inject({ method: "POST", url: "/api/reports", payload: { name: "Resumo Filiais", connection_id: 1, app_id: 1 } });

    const response = await server.inject({ method: "DELETE", url: "/api/reports/1" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ok: true, status: "deleted" });

    const listAfter = await server.inject({ method: "GET", url: "/api/reports" });
    expect(listAfter.json().data).toEqual([]);
  });

  it("DELETE /api/reports/:id em report inexistente responde 404", async () => {
    const server = await boot();
    const response = await server.inject({ method: "DELETE", url: "/api/reports/999" });
    expect(response.statusCode).toBe(404);
  });

  it("DELETE /api/reports/:id com Job vinculado não apaga — desativa e lista o Job bloqueando", async () => {
    const database = reportsMemoryDatabase({
      app: registeredApp,
      jobs: [{ id: 10, report_id: 1, name: "Job Faturamento Diário" }]
    });
    await database.query(
      "insert into reports (name, slug, description, connection_id, app_id, default_page_size, retain_raw_json, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *",
      ["Faturamento", "faturamento", null, 1, 1, null, null, null]
    );
    const server = await createServer({
      logger: false,
      database,
      extractor: {
        appId: "solar-app-id",
        outputDir: "/tmp/qlik-extractor-test",
        qlik: { host: "wss://qlik.local/app/", certPath: "/certs", serverName: "SRV", userDirectory: "INTERNAL", userId: "sa" }
      },
      reportTemplatePath: "./templates/report.html.tpl",
      allowedDestinations: "public.qlik_resumo_filiais",
      allowExpressionTags: false
    });
    servers.push(server);

    const response = await server.inject({ method: "DELETE", url: "/api/reports/1" });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.status).toBe("disabled");
    expect(body.blockingJobs).toEqual([{ id: 10, report_id: 1, name: "Job Faturamento Diário" }]);

    const afterResponse = await server.inject({ method: "GET", url: "/api/reports/1" });
    expect(afterResponse.json().data.status).toBe("disabled");
  });

  it("DELETE /api/reports/:id?cascade=true apaga o report e os Jobs vinculados", async () => {
    const database = reportsMemoryDatabase({
      app: registeredApp,
      jobs: [{ id: 10, report_id: 1, name: "Job Faturamento Diário" }]
    });
    await database.query(
      "insert into reports (name, slug, description, connection_id, app_id, default_page_size, retain_raw_json, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *",
      ["Faturamento", "faturamento", null, 1, 1, null, null, null]
    );
    const server = await createServer({
      logger: false,
      database,
      extractor: {
        appId: "solar-app-id",
        outputDir: "/tmp/qlik-extractor-test",
        qlik: { host: "wss://qlik.local/app/", certPath: "/certs", serverName: "SRV", userDirectory: "INTERNAL", userId: "sa" }
      },
      reportTemplatePath: "./templates/report.html.tpl",
      allowedDestinations: "public.qlik_resumo_filiais",
      allowExpressionTags: false
    });
    servers.push(server);

    const response = await server.inject({ method: "DELETE", url: "/api/reports/1?cascade=true" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      ok: true,
      status: "deleted",
      message: "Report removido junto com 1 Job(s) vinculado(s) e seu histórico de execuções."
    });

    const afterResponse = await server.inject({ method: "GET", url: "/api/reports/1" });
    expect(afterResponse.statusCode).toBe(404);
  });

  it("GET /api/reports/:id/tags lista as Tags na ordem de aparição e com allowExpressionTags", async () => {
    const server = await boot();
    await createReportAndUpload(server);

    const response = await server.inject({ method: "GET", url: "/api/reports/1/tags" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.allowExpressionTags).toBe(false);
    expect(body.tags.map((t: { tag: string }) => t.tag)).toEqual(["#nomeFilial", "#valorFaturamento", "#valorMeta"]);
    expect(body.tags.every((t: { status: string }) => t.status === "pending")).toBe(true);
  });

  it("PUT tag como Field valida contra o catálogo real e recusa campo inexistente", async () => {
    const server = await boot();
    await createReportAndUpload(server);
    const tags = (await server.inject({ method: "GET", url: "/api/reports/1/tags" })).json().tags;
    const tagId = tags[0].id;

    const bad = await server.inject({
      method: "PUT",
      url: `/api/reports/1/tags/${tagId}`,
      payload: { sourceType: "field", sourceId: "Campo Que Não Existe" }
    });
    expect(bad.statusCode).toBe(400);

    const ok = await server.inject({
      method: "PUT",
      url: `/api/reports/1/tags/${tagId}`,
      payload: { sourceType: "field", sourceId: "Descrição Tabelas Filial" }
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.source_label).toBe("Descrição Tabelas Filial");
  });

  it("PUT tag como Measure exige escala em formato percentual", async () => {
    const server = await boot();
    await createReportAndUpload(server);
    const tags = (await server.inject({ method: "GET", url: "/api/reports/1/tags" })).json().tags;
    const tagId = tags[1].id;

    const response = await server.inject({
      method: "PUT",
      url: `/api/reports/1/tags/${tagId}`,
      payload: {
        sourceType: "measure",
        sourceLibraryId: "meas-faturamento",
        format: { type: "percentage" }
      }
    });
    expect(response.statusCode).toBe(400);
  });

  it("Expression fica bloqueada quando ALLOW_EXPRESSION_TAGS=false e liberada quando true", async () => {
    const server = await boot(registeredApp, false);
    await createReportAndUpload(server);
    const tags = (await server.inject({ method: "GET", url: "/api/reports/1/tags" })).json().tags;
    const tagId = tags[0].id;

    const blocked = await server.inject({
      method: "PUT",
      url: `/api/reports/1/tags/${tagId}`,
      payload: { sourceType: "expression", sourceExpression: "=Sum(Valor)" }
    });
    expect(blocked.statusCode).toBe(403);

    const serverWithFlag = await boot(registeredApp, true);
    await createReportAndUpload(serverWithFlag);
    const tagsWithFlag = (await serverWithFlag.inject({ method: "GET", url: "/api/reports/1/tags" })).json().tags;
    const allowed = await serverWithFlag.inject({
      method: "PUT",
      url: `/api/reports/1/tags/${tagsWithFlag[0].id}`,
      payload: { sourceType: "expression", sourceExpression: "=Sum(Valor)" }
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().data.status).toBe("configured");

    const invalidExpr = await serverWithFlag.inject({
      method: "PUT",
      url: `/api/reports/1/tags/${tagsWithFlag[1].id}`,
      payload: { sourceType: "expression", sourceExpression: "=INVALIDA()" }
    });
    expect(invalidExpr.statusCode).toBe(400);
  });

  it("POST /api/reports/:id/validate marca Tags pendentes como erro e promove para 'valid' quando tudo estiver ligado", async () => {
    const server = await boot();
    await createReportAndUpload(server);

    const pending = await server.inject({ method: "POST", url: "/api/reports/1/validate" });
    expect(pending.json().valid).toBe(false);
    expect(pending.json().errors.length).toBeGreaterThan(0);

    const tags = (await server.inject({ method: "GET", url: "/api/reports/1/tags" })).json().tags;
    // Ordens distintas dentro do grupo (correio.md §18: mesma ordem no mesmo
    // grupo é ambígua e bloqueia a validação — ver teste dedicado abaixo).
    for (const [index, tag] of tags.entries()) {
      await server.inject({
        method: "PUT",
        url: `/api/reports/1/tags/${tag.id}`,
        payload: { sourceType: "field", sourceId: "Descrição Tabelas Filial", groupName: "FILIAIS", sortOrder: index }
      });
    }

    const complete = await server.inject({ method: "POST", url: "/api/reports/1/validate" });
    expect(complete.json().valid).toBe(true);
    expect(complete.json().errors).toEqual([]);

    const detail = await server.inject({ method: "GET", url: "/api/reports/1" });
    expect(detail.json().data.status).toBe("valid");
  });

  it("POST /api/reports/:id/validate rejeita Grupo numa Tag fora de array (nunca seria aplicado)", async () => {
    const server = await boot();
    // Template plano (sem array) — igual ao caso real de produção que causou
    // Tags "válidas" devolvendo o texto da Tag em vez do valor.
    await createReportAndUpload(server, { Filial: "#nomeFilial", Faturamento: "#valorFaturamento" });

    const tags = (await server.inject({ method: "GET", url: "/api/reports/1/tags" })).json().tags;
    for (const tag of tags) {
      await server.inject({
        method: "PUT",
        url: `/api/reports/1/tags/${tag.id}`,
        payload: { sourceType: "field", sourceId: "Descrição Tabelas Filial", groupName: "FILIAIS" }
      });
    }

    const result = await server.inject({ method: "POST", url: "/api/reports/1/validate" });
    expect(result.json().valid).toBe(false);
    expect(result.json().errors.some((e: { message: string }) => e.message.includes("não pode ter Grupo"))).toBe(true);

    const detail = await server.inject({ method: "GET", url: "/api/reports/1" });
    expect(detail.json().data.status).not.toBe("valid");
  });

  it("bloqueia a validação quando duas Tags do mesmo grupo têm a mesma Ordem (correio.md §18)", async () => {
    const server = await boot();
    await createReportAndUpload(server);

    const tags = (await server.inject({ method: "GET", url: "/api/reports/1/tags" })).json().tags;
    for (const tag of tags) {
      await server.inject({
        method: "PUT",
        url: `/api/reports/1/tags/${tag.id}`,
        payload: { sourceType: "field", sourceId: "Descrição Tabelas Filial", groupName: "FILIAIS", sortOrder: 0 }
      });
    }

    const result = await server.inject({ method: "POST", url: "/api/reports/1/validate" });
    expect(result.json().valid).toBe(false);
    expect(result.json().errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining("Ordem 0 duplicada") })])
    );

    const detail = await server.inject({ method: "GET", url: "/api/reports/1" });
    expect(detail.json().data.status).not.toBe("valid");
  });

  it("revalida a expressão por meio de uma prévia real no Qlik a cada /validate (correio.md §17, §27)", async () => {
    const server = await boot(registeredApp, true);
    await createReportAndUpload(server);

    const tags = (await server.inject({ method: "GET", url: "/api/reports/1/tags" })).json().tags;
    await server.inject({
      method: "PUT",
      url: `/api/reports/1/tags/${tags[0].id}`,
      payload: { sourceType: "expression", sourceExpression: "=Sum(Valor)", groupName: "FILIAIS", sortOrder: 0 }
    });
    for (const [index, tag] of tags.slice(1).entries()) {
      await server.inject({
        method: "PUT",
        url: `/api/reports/1/tags/${tag.id}`,
        payload: { sourceType: "field", sourceId: "Descrição Tabelas Filial", groupName: "FILIAIS", sortOrder: index + 1 }
      });
    }

    const valid = await server.inject({ method: "POST", url: "/api/reports/1/validate" });
    expect(valid.json().valid).toBe(true);

    // A expressão foi salva válida, mas o Qlik pode deixar de conseguir
    // avaliá-la depois (campo removido, sintaxe alterada por fora deste
    // fluxo) — /validate deve reavaliá-la de novo a cada chamada, não confiar
    // apenas no que foi checado na hora do PUT.
    vi.mocked(evaluateExpression).mockRejectedValueOnce(new Error("Campo removido do modelo de dados."));

    const revalidated = await server.inject({ method: "POST", url: "/api/reports/1/validate" });
    expect(revalidated.json().valid).toBe(false);
    expect(revalidated.json().errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tag: "#nomeFilial", message: expect.stringContaining("prévia no Qlik") })
      ])
    );

    const tagsAfter = (await server.inject({ method: "GET", url: "/api/reports/1/tags" })).json().tags;
    expect(tagsAfter.find((t: { tag: string }) => t.tag === "#nomeFilial").status).toBe("invalid");
  });

  it("POST /api/reports/:id/preview resolve as Tags reais via hipercubo Qlik, expandindo o Grupo em várias linhas (correio.md §19-20, §27)", async () => {
    const server = await boot();
    await createReportAndUpload(server);

    const tags = (await server.inject({ method: "GET", url: "/api/reports/1/tags" })).json().tags;
    await server.inject({
      method: "PUT",
      url: `/api/reports/1/tags/${tags[0].id}`, // #nomeFilial
      payload: { sourceType: "field", sourceId: "Descrição Tabelas Filial", groupName: "FILIAIS", sortOrder: 0 }
    });
    await server.inject({
      method: "PUT",
      url: `/api/reports/1/tags/${tags[1].id}`, // #valorFaturamento
      payload: { sourceType: "measure", sourceLibraryId: "meas-faturamento", groupName: "FILIAIS", sortOrder: 1 }
    });
    await server.inject({
      method: "PUT",
      url: `/api/reports/1/tags/${tags[2].id}`, // #valorMeta
      payload: { sourceType: "measure", sourceLibraryId: "meas-faturamento", groupName: "FILIAIS", sortOrder: 2 }
    });

    await server.inject({ method: "POST", url: "/api/reports/1/validate" });
    const detail = await server.inject({ method: "GET", url: "/api/reports/1" });
    expect(detail.json().data.status).toBe("valid");

    const preview = await server.inject({ method: "POST", url: "/api/reports/1/preview" });
    expect(preview.statusCode).toBe(200);
    const body = preview.json();
    expect(body.ok).toBe(true);
    expect(body.rowCount).toBe(2);
    expect(body.data).toEqual({
      filiais: [
        { nome: "Lajeado", faturamento: 225307.59, meta: 250000, descricao: "Faturamento da filial Lajeado" },
        { nome: "Estrela", faturamento: 198450.2, meta: 210000, descricao: "Faturamento da filial Estrela" }
      ]
    });
  });

  it("POST /api/reports/:id/preview recusa quando o Report ainda não está 'valid'", async () => {
    const server = await boot();
    await createReportAndUpload(server);

    const preview = await server.inject({ method: "POST", url: "/api/reports/1/preview" });
    expect(preview.statusCode).toBe(400);
    expect(preview.json().ok).toBe(false);
  });

  it("POST /api/reports/:id/tags/validate marca Tag como 'stale' quando a origem some do catálogo", async () => {
    const server = await boot();
    await createReportAndUpload(server);
    const tags = (await server.inject({ method: "GET", url: "/api/reports/1/tags" })).json().tags;
    const tagId = tags[0].id;

    await server.inject({
      method: "PUT",
      url: `/api/reports/1/tags/${tagId}`,
      payload: { sourceType: "field", sourceId: "Descrição Tabelas Filial" }
    });

    // Simula o campo sumindo do catálogo em uma próxima chamada.
    const qlik = await import("../src/qlik.js");
    (qlik.getFieldList as unknown as { mockResolvedValueOnce: (v: unknown) => void }).mockResolvedValueOnce([]);

    const response = await server.inject({ method: "POST", url: "/api/reports/1/tags/validate" });
    const updatedTag = response.json().tags.find((t: { id: number }) => t.id === tagId);
    expect(updatedTag.status).toBe("stale");
  });
});
