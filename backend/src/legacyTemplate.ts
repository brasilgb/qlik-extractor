import type { ReportTemplateV1 } from "./reportTemplate.js";

/**
 * Detecta se um JSON enviado é um "template legado": um registro de exemplo
 * plano (objeto não aninhado) sem a estrutura do contrato canônico v1
 * (correio.md, seção 5 — "importação de template legado").
 */
export function isLegacyTemplate(candidate: unknown): candidate is Record<string, unknown> {
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
    return false;
  }
  if ("schemaVersion" in candidate || "source" in candidate || "query" in candidate || "fields" in candidate) {
    return false;
  }
  const values = Object.values(candidate as Record<string, unknown>);
  if (values.length === 0) {
    return false;
  }
  // Um template legado tem só valores escalares (ou null) — nada de objetos/arrays aninhados.
  return values.every((v) => v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean");
}

function inferType(value: unknown): ReportTemplateV1["fields"][number]["type"] {
  if (typeof value === "number") {
    return Number.isInteger(value) ? "integer" : "decimal";
  }
  if (typeof value === "boolean") {
    return "boolean";
  }
  // Sem exemplo (null) ou string: não há como inferir com segurança além de "string".
  return "string";
}

/**
 * Converte um template legado (registro de exemplo flat) em um draft canônico.
 * Nunca infere ligação com o Qlik nem tipos além do óbvio a partir do valor de
 * exemplo — o operador precisa confirmar tipos e mapear as fontes manualmente
 * na etapa seguinte (Sprint 3).
 */
export function convertLegacyTemplateToDraft(
  legacy: Record<string, unknown>,
  meta: { name: string; connectionId: number; appId: number }
): ReportTemplateV1 {
  return {
    schemaVersion: 1,
    name: meta.name,
    source: { connectionId: meta.connectionId, appId: meta.appId },
    query: { dimensions: [], measures: [], variables: [], filters: [], sort: [], pageSize: 1000 },
    fields: Object.entries(legacy).map(([target, value]) => ({
      target,
      type: inferType(value),
      required: false,
      nullable: true
    })),
    output: {
      rootName: "data",
      fileNamePattern: `${meta.name.toLowerCase().replace(/[^a-z0-9_-]/g, "_")}_{date}_{runId}.json`,
      retainRaw: true
    },
    destination: {
      schema: "public",
      table: meta.name.toLowerCase().replace(/[^a-z0-9_]/g, "_"),
      writeMode: "upsert",
      conflictKeys: []
    }
  };
}
