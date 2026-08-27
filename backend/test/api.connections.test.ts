import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createServer } from "../src/server.js";
import { createDatabase } from "../src/database.js";

// Mock do módulo extractor para evitar chamadas reais ao Qlik
vi.mock("../src/extractor.js", async () => {
    const originalModule = await vi.importActual("../src/extractor.js");
    return {
        ...originalModule,
        getAppList: vi.fn().mockResolvedValue([
            { qlik_app_id: "app-1-id", name: "App 1" },
            { qlik_app_id: "app-2-id", name: "App 2" },
        ]),
    };
});

// Teste de integração real: exige um PostgreSQL de teste acessível via
// TEST_DATABASE_URL (schema equivalente ao de produção). Sem essa variável,
// a suíte é pulada — não usamos o banco `qlik_extractor` de produção aqui.
describe.runIf(process.env.TEST_DATABASE_URL).sequential("Connections and Apps API", () => {
    let server: FastifyInstance;

    beforeAll(async () => {
        // A suíte só roda quando TEST_DATABASE_URL está definida (ver describe.runIf acima).
        const database = createDatabase(process.env.TEST_DATABASE_URL as string);

        server = await createServer({
            database,
            // Configurações de extractor e reporter não são relevantes para estes testes
            extractor: {
                appId: "test-app",
                outputDir: "/tmp/qlik-extractor-test",
                qlik: {
                    host: "localhost",
                    certPath: "/tmp/certs",
                    serverName: "localhost",
                    userDirectory: "test",
                    userId: "test",
                },
            },
            reportTemplatePath: "",
        });

        await server.ready();
    });

    afterAll(async () => {
        await server.close();
    });

    const connectionPayload = {
        name: "Test Connection",
        connection_type: "qlik_local",
        host: "qlik.example.com",
        port: 4747,
        cert_path: "/certs/test",
        server_name: "qlik.example.com",
        user_directory: "EXAMPLE",
        user_id: "testuser",
    };

    let connectionId: number;

    it("should create a new connection", async () => {
        const response = await request(server.server)
            .post("/api/connections")
            .send(connectionPayload)
            .expect(201);

        expect(response.body.ok).toBe(true);
        expect(response.body.status).toBe("connection_created");
        expect(response.body.data.name).toBe(connectionPayload.name);
        expect(response.body.data.id).toBeTypeOf("number");

        connectionId = response.body.data.id;
    });

    it("should return 409 Conflict for a duplicate connection name", async () => {
        const response = await request(server.server)
            .post("/api/connections")
            .send(connectionPayload)
            .expect(409);

        expect(response.body.ok).toBe(false);
        expect(response.body.error).toBe("Já existe uma conexão com este nome.");
    });

    it("should list connections", async () => {
        const response = await request(server.server)
            .get("/api/connections")
            .expect(200);

        expect(response.body.ok).toBe(true);
        expect(Array.isArray(response.body.data)).toBe(true);
        expect(response.body.data.length).toBeGreaterThan(0);
        const found = response.body.data.find((c: any) => c.id === connectionId);
        expect(found).toBeDefined();
        expect(found.name).toBe(connectionPayload.name);
    });

    it("should sync apps for a connection", async () => {
        expect(connectionId).toBeDefined();

        const response = await request(server.server)
            .post(`/api/connections/${connectionId}/apps/sync`)
            .expect(200);

        expect(response.body.ok).toBe(true);
        expect(response.body.status).toBe("synced");
        // O mock de getAppList retorna 2 apps
        expect(response.body.synced).toBe(2);
    });

    it("should list apps for a connection", async () => {
        const response = await request(server.server)
            .get(`/api/connections/${connectionId}/apps`)
            .expect(200);

        expect(response.body.ok).toBe(true);
        expect(Array.isArray(response.body.data)).toBe(true);
        expect(response.body.data.length).toBe(2);

        const app1 = response.body.data.find((a: any) => a.qlik_app_id === "app-1-id");
        expect(app1).toBeDefined();
        expect(app1.name).toBe("App 1");
    });

    it("should return an empty list for a connection with no apps", async () => {
        // Cria uma nova conexão que não será sincronizada
        const noAppsConnPayload = { ...connectionPayload, name: "No Apps Connection" };
        const connResponse = await request(server.server)
            .post("/api/connections")
            .send(noAppsConnPayload);
        const noAppsConnectionId = connResponse.body.data.id;

        const response = await request(server.server)
            .get(`/api/connections/${noAppsConnectionId}/apps`)
            .expect(200);

        expect(response.body.ok).toBe(true);
        expect(response.body.data).toEqual([]);
    });
});