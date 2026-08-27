import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database, DbClient } from "../src/database.js";
import { createServer } from "../src/server.js";

const UNREACHABLE_HOST = "unreachable.example.com";
const MISSING_APP_ID = "11111111-1111-1111-1111-111111111111";
const REAL_APP_NAME = "Resumo Comercial";

/** Cria um diretório temporário com os 3 arquivos de certificado exigidos. */
async function fakeCertDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "qlik-extractor-certs-"));
  await Promise.all(
    ["client.pem", "client_key.pem", "root.pem"].map((file) => writeFile(join(dir, file), "fake"))
  );
  return dir;
}

vi.mock("../src/qlik.js", async () => ({
  ...(await vi.importActual<typeof import("../src/qlik.js")>("../src/qlik.js")),
  withQlikGlobal: vi.fn(async (config: { host: string }, run: (global: unknown) => unknown) => {
    if (config.host.includes(UNREACHABLE_HOST)) {
      throw new Error("ECONNREFUSED");
    }
    return run({
      engineVersion: async () => ({ qComponentVersion: "12.936.0" }),
      getDocList: async () => []
    });
  }),
  withQlikDoc: vi.fn(async (_config: unknown, appId: string, run: (doc: unknown) => unknown) => {
    if (appId === MISSING_APP_ID) {
      throw new Error("Falha ao abrir o aplicativo Qlik.");
    }
    return run({
      getAppLayout: async () => ({ qTitle: REAL_APP_NAME }),
      getAllInfos: async () => []
    });
  })
}));

/**
 * Mock relacional mínimo para `connections` e `apps`, cobrindo apenas o SQL
 * literal emitido por database.ts para as rotas exercitadas aqui.
 */
function connectionsMemoryDatabase(options: { dependentAppIds?: Set<number> } = {}) {
  let nextConnectionId = 1;
  let nextAppId = 1;
  const connections = new Map<number, Record<string, unknown>>();
  const apps = new Map<number, Record<string, unknown>>();
  const dependentAppIds = options.dependentAppIds ?? new Set<number>();

  function conflictError(message: string): Error & { code: string } {
    const error = new Error(message) as Error & { code: string };
    error.code = "23505";
    return error;
  }

  function fkError(message: string): Error & { code: string } {
    const error = new Error(message) as Error & { code: string };
    error.code = "23503";
    return error;
  }

  const client: DbClient = {
    async query<T>(sql: string, params: unknown[] = []) {
      const s = sql.trim().toLowerCase().replace(/\s+/g, " ");

      if (s.startsWith("insert into connections")) {
        const [name, connection_type, host, port, virtual_proxy, cert_path, key_path, ca_path, server_name, user_directory, user_id] = params;
        if ([...connections.values()].some((c) => c.name === name)) {
          throw conflictError("duplicate key value violates unique constraint \"connections_name_key\"");
        }
        const id = nextConnectionId++;
        const row = {
          id, name, connection_type, host, port, virtual_proxy, cert_path, key_path, ca_path,
          server_name, user_directory, user_id, enabled: true,
          last_test_status: null, last_tested_at: null,
          created_at: new Date(), updated_at: new Date()
        };
        connections.set(id, row);
        return { rows: [row as T] };
      }

      if (s.startsWith("select * from connections where id")) {
        const row = connections.get(params[0] as number);
        return { rows: row ? [row as T] : [] };
      }

      if (s.startsWith("select * from connections order by")) {
        return { rows: [...connections.values()] as T[] };
      }

      if (s.startsWith("update connections set name")) {
        const id = params[0] as number;
        const row = connections.get(id);
        if (!row) return { rows: [] };
        const [, name, connection_type, host, port, virtual_proxy, cert_path, key_path, ca_path, server_name, user_directory, user_id] = params;
        Object.assign(row, { name, connection_type, host, port, virtual_proxy, cert_path, key_path, ca_path, server_name, user_directory, user_id });
        return { rows: [row as T] };
      }

      if (s.includes("update connections set last_test_status")) {
        const row = connections.get(params[0] as number);
        if (row) row.last_test_status = params[1];
        return { rows: [] };
      }

      if (s.startsWith("insert into apps")) {
        const [connection_id, qlik_app_id, name] = params;
        const dup = [...apps.values()].some((a) => a.connection_id === connection_id && a.qlik_app_id === qlik_app_id);
        if (dup) {
          throw conflictError("duplicate key value violates unique constraint \"apps_connection_qlik_app_key\"");
        }
        const id = nextAppId++;
        const row = { id, connection_id, qlik_app_id, name, enabled: true, catalog_hash: null, catalog_synced_at: null, created_at: new Date(), updated_at: new Date() };
        apps.set(id, row);
        return { rows: [row as T] };
      }

      if (s.startsWith("select * from apps where id")) {
        const row = apps.get(params[0] as number);
        return { rows: row ? [row as T] : [] };
      }

      if (s.startsWith("select * from apps where connection_id")) {
        const rows = [...apps.values()].filter((a) => a.connection_id === params[0] && a.enabled);
        return { rows: rows as T[] };
      }

      if (s.startsWith("delete from apps where id")) {
        const id = params[0] as number;
        if (dependentAppIds.has(id)) {
          throw fkError("update or delete on table \"apps\" violates foreign key constraint \"reports_app_fk\"");
        }
        apps.delete(id);
        return { rows: [] };
      }

      if (s.includes("update apps set enabled = false where id")) {
        const row = apps.get(params[0] as number);
        if (row) row.enabled = false;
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

  return database;
}

describe("Connections & Apps API", () => {
  const servers: FastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(servers.map((s) => s.close()));
    servers.length = 0;
    vi.clearAllMocks();
  });

  async function boot(dbOptions: Parameters<typeof connectionsMemoryDatabase>[0] = {}) {
    const server = await createServer({
      logger: false,
      database: connectionsMemoryDatabase(dbOptions),
      extractor: {
        appId: "solar-app-id",
        outputDir: "/tmp/qlik-extractor-test",
        qlik: { host: "wss://qlik.local/app/", certPath: "/certs", serverName: "SRV", userDirectory: "INTERNAL", userId: "sa" }
      },
      reportTemplatePath: "./templates/report.html.tpl"
    });
    servers.push(server);
    return server;
  }

  const validConnection = {
    name: "bi2.gruposolar.com.br",
    connection_type: "qlik_local",
    host: "bi2.gruposolar.com.br",
    port: 4747,
    cert_path: "/app/certs",
    server_name: "bi2.gruposolar.com.br",
    user_directory: "INTERNAL",
    user_id: "sa_api"
  };

  it("exige nome, host, porta válida e caminho dos certificados", async () => {
    const server = await boot();

    const noName = await server.inject({ method: "POST", url: "/api/connections", payload: { ...validConnection, name: "" } });
    expect(noName.statusCode).toBe(400);

    const noHost = await server.inject({ method: "POST", url: "/api/connections", payload: { ...validConnection, host: "" } });
    expect(noHost.statusCode).toBe(400);

    const badPort = await server.inject({ method: "POST", url: "/api/connections", payload: { ...validConnection, port: 70000 } });
    expect(badPort.statusCode).toBe(400);

    const noCert = await server.inject({ method: "POST", url: "/api/connections", payload: { ...validConnection, cert_path: "" } });
    expect(noCert.statusCode).toBe(400);
  });

  it("cria uma conexão e rejeita nome duplicado no segundo salvamento", async () => {
    const server = await boot();

    const first = await server.inject({ method: "POST", url: "/api/connections", payload: validConnection });
    expect(first.statusCode).toBe(201);

    const second = await server.inject({ method: "POST", url: "/api/connections", payload: validConnection });
    expect(second.statusCode).toBe(409);
  });

  it("teste de conexão falha de forma sanitizada quando os certificados não existem", async () => {
    const server = await boot();
    const created = await server.inject({ method: "POST", url: "/api/connections", payload: { ...validConnection, cert_path: "/nao/existe" } });
    const id = created.json().data.id;

    const response = await server.inject({ method: "POST", url: `/api/connections/${id}/test` });
    const body = response.json();

    expect(response.statusCode).toBe(400);
    expect(body.ok).toBe(false);
    expect(body.error).toBe("Não foi possível conectar ao Qlik Sense. Verifique o servidor, a porta e os certificados.");
    // Nunca deve vazar stack trace ou caminho de arquivo na resposta.
    expect(JSON.stringify(body)).not.toMatch(/at .*\.ts:\d+/);
    expect(JSON.stringify(body)).not.toContain("/nao/existe");
  });

  it("teste de conexão com certificados existentes tenta abrir sessão real no Qlik", async () => {
    const server = await boot();
    const certDir = await fakeCertDir();
    const created = await server.inject({
      method: "POST",
      url: "/api/connections",
      payload: { ...validConnection, cert_path: certDir, host: UNREACHABLE_HOST }
    });
    const id = created.json().data.id;

    const response = await server.inject({ method: "POST", url: `/api/connections/${id}/test` });
    const body = response.json();

    expect(response.statusCode).toBe(502);
    expect(body.error).toBe("Não foi possível conectar ao Qlik Sense. Verifique o servidor, a porta e os certificados.");
  });

  it("rejeita Application ID vazio e inválido", async () => {
    const server = await boot();
    const created = await server.inject({ method: "POST", url: "/api/connections", payload: validConnection });
    const id = created.json().data.id;

    const empty = await server.inject({ method: "POST", url: `/api/connections/${id}/apps`, payload: { qlik_app_id: "" } });
    expect(empty.statusCode).toBe(400);

    const invalid = await server.inject({ method: "POST", url: `/api/connections/${id}/apps`, payload: { qlik_app_id: "not-a-uuid" } });
    expect(invalid.statusCode).toBe(400);
  });

  it("rejeita aplicação inexistente no Qlik sem cadastrar silenciosamente", async () => {
    const server = await boot();
    const created = await server.inject({ method: "POST", url: "/api/connections", payload: validConnection });
    const id = created.json().data.id;

    const response = await server.inject({ method: "POST", url: `/api/connections/${id}/apps`, payload: { qlik_app_id: MISSING_APP_ID } });
    expect(response.statusCode).toBe(502);
    expect(response.json().error).toContain("Não foi possível localizar ou abrir");
  });

  it("adiciona aplicação com sucesso e obtém o nome real do Qlik", async () => {
    const server = await boot();
    const created = await server.inject({ method: "POST", url: "/api/connections", payload: validConnection });
    const id = created.json().data.id;
    const appId = "22222222-2222-2222-2222-222222222222";

    const response = await server.inject({ method: "POST", url: `/api/connections/${id}/apps`, payload: { qlik_app_id: appId } });
    const body = response.json();

    expect(response.statusCode).toBe(201);
    expect(body.data.qlik_app_id).toBe(appId);
    expect(body.data.name).toBe(REAL_APP_NAME);
  });

  it("rejeita aplicação duplicada na mesma conexão", async () => {
    const server = await boot();
    const created = await server.inject({ method: "POST", url: "/api/connections", payload: validConnection });
    const id = created.json().data.id;
    const appId = "33333333-3333-3333-3333-333333333333";

    await server.inject({ method: "POST", url: `/api/connections/${id}/apps`, payload: { qlik_app_id: appId } });
    const second = await server.inject({ method: "POST", url: `/api/connections/${id}/apps`, payload: { qlik_app_id: appId } });

    expect(second.statusCode).toBe(409);
  });

  it("bloqueia exclusão física de app com dependência e apenas desativa", async () => {
    const dependentAppIds = new Set([1]);
    const server = await boot({ dependentAppIds });
    const created = await server.inject({ method: "POST", url: "/api/connections", payload: validConnection });
    const connectionId = created.json().data.id;
    await server.inject({ method: "POST", url: `/api/connections/${connectionId}/apps`, payload: { qlik_app_id: "44444444-4444-4444-4444-444444444444" } });

    const response = await server.inject({ method: "DELETE", url: "/api/apps/1" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.status).toBe("disabled");
    expect(body.message).toContain("desativada");
  });
});
