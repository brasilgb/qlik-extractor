import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().positive().default(3001),
  DATABASE_URL: z.string().min(1),
  QLIK_HOST: z.string().min(1),
  QLIK_CERT_PATH: z.string().min(1),
  QLIK_SERVERNAME: z.string().min(1),
  QLIK_USER_DIRECTORY: z.string().min(1),
  QLIK_USER_ID: z.string().min(1),
  QLIK_APP_ID: z.string().min(1),
  OUTPUT_DIR: z.string().min(1).default("/app/output"),
  REPORT_TEMPLATE_PATH: z.string().min(1).default("./templates/report.html.tpl"),
  ALLOWED_DESTINATIONS: z.string().optional(),
  // Libera o tipo de origem "Expression" nas Tags do Report (correio.md §17).
  // O projeto ainda não tem autenticação/papéis, então essa é a única forma
  // de restringir esse recurso avançado até existir um usuário administrativo real.
  ALLOW_EXPRESSION_TAGS: z.coerce.boolean().default(false)
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  return envSchema.parse(source);
}
