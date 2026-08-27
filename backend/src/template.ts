import { z } from "zod";

/**
 * Define a estrutura do template de extração, conforme especificado no `correio.md`.
 * Utiliza Zod para validação.
 */
export const extractionTemplateSchema = z.object({
    name: z.string().min(1),
    version: z.number().int().positive(),
    source: z.object({
        connectionId: z.coerce.number().int().positive(),
        appId: z.coerce.number().int().positive()
    }),
    query: z.object({
        dimensions: z.array(z.string()).min(1),
        measures: z.array(z.string()).min(0),
        filters: z.array(z.any()).optional(), // A ser detalhado futuramente
        sort: z.array(z.any()).optional(), // A ser detalhado futuramente
        pageSize: z.number().int().positive().default(1000)
    }),
    mapping: z.array(
        z.object({
            source: z.string(),
            target: z.string(),
            type: z.enum([
                "string",
                "integer",
                "decimal",
                "currency",
                "percentage",
                "date",
                "timestamp",
                "boolean"
            ]),
            required: z.boolean().default(false)
        })
    ),
    destination: z.object({
        schema: z.string(),
        table: z.string(),
        // "replace" (mesa cheia: delete + insert) foi acrescentado para o
        // destino PostgreSQL de um Job (correio.md módulo 2) — diferente de
        // "replace_partition" (que exige partitionKey/partitionValue), troca
        // a tabela inteira.
        mode: z.enum(["upsert", "append", "replace_partition", "replace"]),
        conflictKeys: z.array(z.string()).optional(),
        partitionKey: z.string().optional(),
        partitionValue: z.any().optional()
    })
});

export type ExtractionTemplate = z.infer<typeof extractionTemplateSchema>;

export function validateTemplate(template: unknown): ExtractionTemplate {
    return extractionTemplateSchema.parse(template);
}