import type { DbClient } from "./database.js";
import type { NormalizationResult } from "./normalizer.js";
import type { ExtractionTemplate } from "./template.js";
import { isDestinationAllowed } from "./destinationAllowlist.js";

export interface PersistResult {
    schema: string;
    table: string;
    mode: string;
    rowCount: number;
}

/**
 * Constrói e executa uma query de UPSERT (INSERT ... ON CONFLICT) para o PostgreSQL.
 * Garante que os dados sejam inseridos ou atualizados de forma idempotente.
 *
 * @param client O cliente de banco de dados transacional.
 * @param destination A configuração de destino do template.
 * @param records Os registros normalizados a serem persistidos.
 * @returns O número de linhas afetadas.
 */
async function upsert(
    client: DbClient,
    destination: ExtractionTemplate["destination"],
    records: NormalizationResult["records"]
): Promise<number> {
    if (!records.length) {
        return 0;
    }

    const firstRecord = records[0];
    const columns = Object.keys(firstRecord);
    const conflictKeys = destination.conflictKeys ?? [];

    if (conflictKeys.length === 0) {
        throw new Error("O modo 'upsert' requer a definição de 'conflictKeys' no template.");
    }

    const valuesPlaceholders = records
        .map(
            (_, rowIndex) =>
                `(${columns.map((_, colIndex) => `$${rowIndex * columns.length + colIndex + 1}`).join(", ")})`
        )
        .join(", ");

    const updateSet = columns
        .filter((col) => !conflictKeys.includes(col))
        .map((col) => `"${col}" = excluded."${col}"`)
        .join(", ");

    const sql = `
    insert into "${destination.schema}"."${destination.table}" (${columns.map((c) => `"${c}"`).join(", ")})
    values ${valuesPlaceholders}
    on conflict (${conflictKeys.map((c) => `"${c}"`).join(", ")})
    do update set ${updateSet};
  `;

    const flatValues = records.flatMap((record) => columns.map((col) => record[col]));
    const result = await client.query(sql, flatValues);
    return result.rowCount ?? 0;
}

/**
 * Constrói e executa uma query de INSERT para o modo 'append'.
 *
 * @param client O cliente de banco de dados transacional.
 * @param destination A configuração de destino do template.
 * @param records Os registros normalizados a serem persistidos.
 * @returns O número de linhas afetadas.
 */
async function append(
    client: DbClient,
    destination: ExtractionTemplate["destination"],
    records: NormalizationResult["records"]
): Promise<number> {
    if (records.length === 0) {
        return 0;
    }

    const firstRecord = records[0];
    const columns = Object.keys(firstRecord);

    const valuesPlaceholders = records
        .map(
            (_, rowIndex) =>
                `(${columns.map((_, colIndex) => `$${rowIndex * columns.length + colIndex + 1}`).join(", ")})`
        )
        .join(", ");

    const sql = `
        insert into "${destination.schema}"."${destination.table}" (${columns.map((c) => `"${c}"`).join(", ")})
        values ${valuesPlaceholders};
    `;

    const flatValues = records.flatMap((record) => columns.map((col) => record[col]));
    const result = await client.query(sql, flatValues);
    return result.rowCount ?? 0;
}

/**
 * Executa a substituição de uma partição de dados.
 * Deleta os registros existentes para a partição e insere os novos.
 *
 * @param client O cliente de banco de dados transacional.
 * @param destination A configuração de destino do template.
 * @param records Os registros normalizados a serem persistidos.
 * @returns O número de linhas inseridas.
 */
async function replacePartition(
    client: DbClient,
    destination: ExtractionTemplate["destination"],
    records: NormalizationResult["records"]
): Promise<number> {
    const { partitionKey, partitionValue } = destination;

    if (!partitionKey || partitionValue === undefined) {
        throw new Error("O modo 'replace_partition' requer 'partitionKey' e 'partitionValue' no template.");
    }

    // Deleta a partição existente
    await client.query(`delete from "${destination.schema}"."${destination.table}" where "${partitionKey}" = $1`, [partitionValue]);

    // Insere os novos dados
    return append(client, destination, records);
}

/**
 * Substitui a tabela inteira: apaga todas as linhas e insere as novas
 * (diferente de `replacePartition`, que exige `partitionKey`/`partitionValue`
 * — usado pelo destino PostgreSQL de um Job com estratégia `replace`).
 */
async function replaceAll(
    client: DbClient,
    destination: ExtractionTemplate["destination"],
    records: NormalizationResult["records"]
): Promise<number> {
    await client.query(`delete from "${destination.schema}"."${destination.table}"`);
    return append(client, destination, records);
}

export async function persistData(
    client: DbClient,
    template: ExtractionTemplate,
    data: NormalizationResult
): Promise<PersistResult> {
    let rowCount = 0;
    switch (template.destination.mode) {
        case "upsert": rowCount = await upsert(client, template.destination, data.records); break;
        case "append": rowCount = await append(client, template.destination, data.records); break;
        case "replace_partition": rowCount = await replacePartition(client, template.destination, data.records); break;
        case "replace": rowCount = await replaceAll(client, template.destination, data.records); break;
        default: throw new Error(`O modo de persistência '${template.destination.mode}' ainda não é suportado.`);
    }

    return {
        schema: template.destination.schema,
        table: template.destination.table,
        mode: template.destination.mode,
        rowCount
    };
}