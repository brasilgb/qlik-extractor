import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtractionResult } from "./extractor.js";

export interface ReporterConfig {
    reportTemplatePath: string;
    outputDir: string;
}

export interface ReportResult {
    reportFile: string;
}

/**
 * Gera um relatório simples a partir do resultado de uma extração.
 * Ele lê o arquivo JSON extraído e aplica um template de string.
 *
 * @param config A configuração do gerador de relatórios.
 * @param extraction O resultado da extração de dados.
 * @returns O caminho para o arquivo de relatório gerado.
 */
export async function generateReport(
    config: ReporterConfig,
    extraction: ExtractionResult
): Promise<ReportResult> {
    // Lê o conteúdo do JSON extraído
    const extractedData = JSON.parse(await readFile(extraction.outputFile, "utf8")) as {
        appLayout: { qTitle: string };
    };

    const reportTemplate = await readFile(config.reportTemplatePath, "utf-8");

    // Lógica de template simples: substitui placeholders no template
    const reportContent = reportTemplate
        .replace("{{APP_ID}}", extraction.appId)
        .replace("{{APP_TITLE}}", extractedData.appLayout.qTitle)
        .replace("{{OBJECT_COUNT}}", extraction.objectCount.toString())
        .replace("{{EXTRACTED_AT}}", extraction.extractedAt);

    const reportFile = join(config.outputDir, `report-${extraction.appId}-${new Date().toISOString().replace(/[:.]/g, "-")}.html`);
    await writeFile(reportFile, reportContent, "utf8");

    return { reportFile };
}