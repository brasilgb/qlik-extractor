import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QueryResultRow } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database, DbClient } from "../src/database.js";
import { createServer } from "../src/server.js";

vi.mock("../src/qlik.js", () => ({
  withQlikGlobal: vi.fn(async (_config, run) =>
    run({
      engineVersion: async () => ({ qComponentVersion: "12.936.0" })
    })
  ),
  withQlikDoc: vi.fn(async (_config, appId, run) =>
    run({
      getAppLayout: async () => ({ qTitle: "Solar", qDocId: appId }),
      getAllInfos: async () => [
        { qId: "sheet-1", qType: "sheet" },
        { qId: "measure-1", qType: "measure" }
      ]
    })
  )
}));

function memoryDatabase(options: { app?: Record<string, unknown> } = {}): Database & { rows: unknown[] } {
  const rows: unknown[] = [];

  const client: DbClient = {
    async query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) {
      if (sql.trim().toLowerCase().startsWith("insert")) {
        rows.push({
          app_id: params[0],
          kind: params[1],
          status: params[2],
          output_file: params[3],
          error_message: params[4]
        });
      }

      // Simula o getAppById (join apps + connections) usado por /api/extractions.
      if (sql.includes("from apps a") && options.app) {
        const match = params[0] === options.app.id ? [options.app as T] : [];
        return { rows: match };
      }

      if (sql.includes("select id")) {
        return { rows: rows as T[] };
      }

      return { rows: [] as T[] };
    }
  };

  return {
    rows,
    query: client.query,
    async transaction<T>(run: (client: DbClient) => Promise<T>) {
      return run(client);
    },
    async close() {
      return undefined;
    }
  };
}

describe("Qlik Extractor API", () => {
  const servers: Awaited<ReturnType<typeof createServer>>[] = [];

  afterEach(async () => {
    await Promise.all(servers.map((server) => server.close()));
    servers.length = 0;
  });

  it("responde health sem depender do Qlik", async () => {
    const server = await createServer({
      logger: false,
      database: memoryDatabase(),
      extractor: {
        appId: "solar-app-id",
        outputDir: await mkdtemp(join(tmpdir(), "qlik-extractor-")),
        qlik: {
          host: "wss://qlik.local/app/",
          certPath: "/certs",
          serverName: "SRV-BI02",
          userDirectory: "INTERNAL",
          userId: "sa_api"
        }
      },
      reportTemplatePath: "./templates/report.html.tpl"
    });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true, service: "qlik-extractor-api" });
  });

  it("extrai catálogo do app configurado e grava JSON no output", async () => {
    const registeredApp = {
      id: 1,
      qlik_app_id: "solar-app-id",
      enabled: true,
      connection: {
        host: "wss://qlik.local/app/",
        cert_path: "/certs",
        server_name: "SRV-BI02",
        user_directory: "INTERNAL",
        user_id: "sa_api"
      }
    };
    const database = memoryDatabase({ app: registeredApp });
    const outputDir = await mkdtemp(join(tmpdir(), "qlik-extractor-"));
    const server = await createServer({
      logger: false,
      database,
      extractor: {
        appId: "solar-app-id",
        outputDir,
        qlik: {
          host: "wss://qlik.local/app/",
          certPath: "/certs",
          serverName: "SRV-BI02",
          userDirectory: "INTERNAL",
          userId: "sa_api"
        }
      },
      reportTemplatePath: "./templates/report.html.tpl"
    });
    servers.push(server);

    const response = await server.inject({
      method: "POST",
      url: "/api/extractions",
      payload: { appId: registeredApp.id }
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.status).toBe("success");
    expect(body.extraction.appId).toBe("solar-app-id");
    expect(body.extraction.objectCount).toBe(2);
    expect(body.extraction.outputFile).toContain(outputDir);

    const file = JSON.parse(await readFile(body.extraction.outputFile, "utf8"));
    expect(file.appId).toBe("solar-app-id");
    expect(file.objects).toEqual([
      { qId: "sheet-1", qType: "sheet" },
      { qId: "measure-1", qType: "measure" }
    ]);
    expect(database.rows).toHaveLength(1);
  });
});
