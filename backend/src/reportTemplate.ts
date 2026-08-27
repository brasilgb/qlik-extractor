import { z } from "zod";

/**
 * Contrato canônico do template de um Report (schemaVersion 1), conforme
 * definido no `correio.md`, seção 5. Este é o formato de entrada/saída
 * validado no upload/colagem de template de um Report — não confundir com
 * `extractionTemplateSchema` (template.ts), usado pelo modo de extração
 * direta (POST /api/extract-data), que segue um contrato mais simples e
 * independente.
 */

// Padrão de placeholder seguro para fileNamePattern: apenas os tokens conhecidos,
// sem separadores de caminho (evita path traversal via nome de arquivo gerado).
const SAFE_FILE_NAME_PATTERN = /^[a-zA-Z0-9_\-{}]+\.(json)$/;
const ALLOWED_PLACEHOLDERS = ["{date}", "{runId}"];

function isSafeFileNamePattern(pattern: string): boolean {
  if (pattern.includes("/") || pattern.includes("\\") || pattern.includes("..")) {
    return false;
  }
  if (!SAFE_FILE_NAME_PATTERN.test(pattern)) {
    return false;
  }
  const placeholders = pattern.match(/\{[a-zA-Z]+\}/g) ?? [];
  return placeholders.every((p) => ALLOWED_PLACEHOLDERS.includes(p));
}

const fieldTypeSchema = z.enum(["string", "integer", "decimal", "date", "timestamp", "boolean"]);

const fieldFormatSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("currency"), currency: z.string().min(1) }),
  z.object({
    type: z.literal("percentage"),
    scale: z.enum(["fraction", "percent"])
  })
]);

const fieldSchema = z.object({
  target: z.string().min(1),
  type: fieldTypeSchema,
  required: z.boolean().default(false),
  nullable: z.boolean().default(true),
  format: fieldFormatSchema.optional(),
  defaultValue: z.unknown().optional()
});

const filterOperatorSchema = z.enum(["eq", "in", "between", "gt", "gte", "lt", "lte"]);

const filterSchema = z.object({
  source: z.string().min(1),
  operator: filterOperatorSchema,
  value: z.unknown(),
  type: z.enum(["string", "integer", "decimal", "date", "timestamp", "boolean"]),
  required: z.boolean().default(false)
});

const sortSchema = z.object({
  field: z.string().min(1),
  direction: z.enum(["asc", "desc"]),
  priority: z.number().int().nonnegative().default(0)
});

export const reportTemplateSchemaV1 = z.object({
  schemaVersion: z.literal(1),
  name: z.string().min(1),
  description: z.string().optional(),
  source: z.object({
    connectionId: z.coerce.number().int().positive(),
    appId: z.coerce.number().int().positive()
  }),
  query: z.object({
    dimensions: z.array(z.string()).default([]),
    measures: z.array(z.string()).default([]),
    variables: z.array(z.string()).default([]),
    filters: z.array(filterSchema).default([]),
    sort: z.array(sortSchema).default([]),
    pageSize: z.number().int().positive().max(50000).default(1000)
  }),
  fields: z.array(fieldSchema).min(1),
  output: z.object({
    rootName: z.string().min(1).default("data"),
    fileNamePattern: z.string().refine(isSafeFileNamePattern, {
      message: "fileNamePattern deve usar apenas {date}/{runId} como placeholders, sem separadores de caminho."
    }),
    retainRaw: z.boolean().default(false)
  }),
  destination: z.object({
    schema: z.string().min(1),
    table: z.string().min(1),
    writeMode: z.enum(["upsert", "append", "replace_partition"]),
    conflictKeys: z.array(z.string()).optional(),
    partitionKey: z.string().optional(),
    partitionValue: z.unknown().optional()
  })
});

export type ReportTemplateV1 = z.infer<typeof reportTemplateSchemaV1>;

export interface TemplateValidationResult {
  valid: boolean;
  errors: Array<{ path: string; message: string }>;
}

/**
 * Valida um JSON candidato contra o contrato canônico v1. Nunca lança —
 * retorna a lista de erros para exibição no wizard de upload.
 */
export function validateReportTemplateV1(candidate: unknown): TemplateValidationResult {
  const result = reportTemplateSchemaV1.safeParse(candidate);
  if (result.success) {
    return { valid: true, errors: [] };
  }
  return {
    valid: false,
    errors: result.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message
    }))
  };
}

/**
 * Validações adicionais que dependem de campos cruzados dentro do próprio
 * template (não capturadas pelo schema Zod isoladamente).
 */
export function validateCrossFieldRules(template: ReportTemplateV1): TemplateValidationResult {
  const errors: Array<{ path: string; message: string }> = [];

  const targets = new Set<string>();
  for (const field of template.fields) {
    if (targets.has(field.target)) {
      errors.push({ path: `fields.${field.target}`, message: "target_field duplicado." });
    }
    targets.add(field.target);

    if (field.type === "decimal" && field.format?.type === "percentage" && !field.format.scale) {
      errors.push({ path: `fields.${field.target}.format`, message: "Percentual exige scale explícito (fraction ou percent)." });
    }
  }

  if (template.destination.writeMode === "upsert") {
    const conflictKeys = template.destination.conflictKeys ?? [];
    if (conflictKeys.length === 0) {
      errors.push({ path: "destination.conflictKeys", message: "writeMode 'upsert' exige conflictKeys." });
    }
    for (const key of conflictKeys) {
      if (!targets.has(key)) {
        errors.push({ path: "destination.conflictKeys", message: `conflictKey '${key}' não existe entre os campos de saída.` });
      }
    }
  }

  if (template.destination.writeMode === "replace_partition") {
    if (!template.destination.partitionKey || template.destination.partitionValue === undefined) {
      errors.push({ path: "destination", message: "writeMode 'replace_partition' exige partitionKey e partitionValue." });
    }
  }

  return { valid: errors.length === 0, errors };
}
