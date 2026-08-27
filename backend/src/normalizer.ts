import type { DataExtractionResult } from "./extractor.js";
import type { QlikNxCell } from "./qlik.js";
import type { ExtractionTemplate } from "./template.js";

export interface NormalizationResult {
    rowCount: number;
    records: Array<Record<string, unknown>>;
}

type MappingField = ExtractionTemplate["mapping"][number];

/**
 * Converte o valor bruto de uma célula do hipercubo Qlik para o tipo declarado
 * no mapeamento do template.
 */
function coerceValue(cell: QlikNxCell, type: MappingField["type"]): unknown {
    switch (type) {
        case "integer":
            return cell.qNum === null || Number.isNaN(cell.qNum) ? null : Math.trunc(cell.qNum);
        case "decimal":
        case "currency":
        case "percentage":
            return cell.qNum === null || Number.isNaN(cell.qNum) ? null : cell.qNum;
        case "boolean":
            return cell.qNum === null ? null : cell.qNum !== 0;
        case "date":
        case "timestamp":
            // O Qlik representa datas/timestamps como números seriais; qText já traz
            // o valor formatado de acordo com o formato definido na aplicação Qlik.
            return cell.qText || null;
        default:
            // Para "string" ou qualquer tipo não reconhecido, usamos a representação textual.
            // Isso mantém a compatibilidade, mas um log de aviso poderia ser útil aqui
            // se `type` não for "string".
            return cell.qText ?? null;
    }
}

/**
 * Normaliza os dados brutos extraídos do hipercubo Qlik em registros planos,
 * de acordo com o mapeamento de campos definido no template de extração.
 *
 * @param template O template de extração, contendo a ordem das dimensões/medidas e o mapeamento.
 * @param extraction O resultado bruto da extração de dados do Qlik.
 * @returns Os registros normalizados, prontos para persistência.
 */
export function normalizeData(
    template: ExtractionTemplate,
    extraction: DataExtractionResult
): NormalizationResult {
    // A ordem das colunas retornadas pelo hipercubo é: dimensões seguidas de medidas.
    const fieldOrder = [...template.query.dimensions, ...template.query.measures];

    const records = extraction.data.flatMap((page) =>
        page.qMatrix.map((row) => {
            const record: Record<string, unknown> = {};

            for (const field of template.mapping) {
                const columnIndex = fieldOrder.indexOf(field.source);

                if (columnIndex === -1) {
                    if (field.required) {
                        throw new Error(
                            `Campo de origem '${field.source}' não encontrado nas dimensões/medidas do template.`
                        );
                    }
                    continue;
                }

                const cell = row[columnIndex];
                record[field.target] = cell ? coerceValue(cell, field.type) : null;
            }

            return record;
        })
    );

    return { rowCount: records.length, records };
}
