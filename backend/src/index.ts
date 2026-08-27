import { createDatabase } from "./database.js";
import { parseAllowedDestinations } from "./destinationAllowlist.js";
import { loadEnv } from "./env.js";
import { createServer } from "./server.js";
import { startScheduler } from "./scheduler.js";

const env = loadEnv();
const database = createDatabase(env.DATABASE_URL);

const server = await createServer({
  extractor: {
    appId: env.QLIK_APP_ID,
    outputDir: env.OUTPUT_DIR,
    qlik: {
      host: env.QLIK_HOST,
      certPath: env.QLIK_CERT_PATH,
      serverName: env.QLIK_SERVERNAME,
      userDirectory: env.QLIK_USER_DIRECTORY,
      userId: env.QLIK_USER_ID
    }
  },
  database,
  reportTemplatePath: env.REPORT_TEMPLATE_PATH,
  allowedDestinations: env.ALLOWED_DESTINATIONS,
  allowExpressionTags: env.ALLOW_EXPRESSION_TAGS
});

// Agendador de Tasks (correio.md módulo 3) — persistido no banco, roda em
// processo separado da fila de requisições HTTP, mas reaproveita o mesmo
// `database` e `runJob` que a API usa para execução manual de Jobs.
const scheduler = startScheduler({
  database,
  outputDir: env.OUTPUT_DIR,
  allowedDestinations: parseAllowedDestinations(env.ALLOWED_DESTINATIONS)
});

const close = async () => {
  scheduler.stop();
  await server.close();
  await database.close();
};

process.once("SIGTERM", () => void close());
process.once("SIGINT", () => void close());

await server.listen({ host: "0.0.0.0", port: env.PORT });
