import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { QlikConfig, QlikDataPage, QlikHyperCube, QlikHyperCubeDef } from "./qlik.js";
import { withQlikDoc, withQlikGlobal } from "./qlik.js";
import type { ExtractionTemplate } from "./template.js";

export interface ExtractorConfig {
  qlik: QlikConfig;
  appId: string;
  outputDir: string;
}

export interface ExtractionResult {
  appId: string;
  kind: "catalog";
  outputFile: string;
  objectCount: number;
  extractedAt: string;
}

export interface DataExtractionResult {
  kind: "data";
  templateName: string;
  rowCount: number;
  pages: number;
  data: QlikDataPage[];
}

export async function checkQlik(config: QlikConfig): Promise<{ engineVersion: string }> {
  return withQlikGlobal(config, async (global) => {
    const version = await global.engineVersion();
    return { engineVersion: version.qComponentVersion };
  });
}

export async function getAppList(
  config: QlikConfig
): Promise<Array<{ qlik_app_id: string; name: string }>> {
  return withQlikGlobal(config, async (global) => {
    const docs = await global.getDocList();
    return docs.map((doc) => ({ qlik_app_id: doc.qDocId, name: doc.qDocName }));
  });
}

/**
 * Abre um único aplicativo pelo Application ID e devolve seu título real,
 * usado na tela de configuração ao cadastrar um app manualmente — nunca
 * cadastramos silenciosamente um app que não pôde ser aberto no Qlik.
 */
export async function getAppInfo(config: QlikConfig, qlikAppId: string): Promise<{ name: string }> {
  return withQlikDoc(config, qlikAppId, async (doc) => {
    const layout = await doc.getAppLayout();
    const title = typeof layout.qTitle === "string" && layout.qTitle.trim() ? layout.qTitle.trim() : qlikAppId;
    return { name: title };
  });
}

export async function extractCatalog(config: ExtractorConfig): Promise<ExtractionResult> {
  const extractedAt = new Date().toISOString();
  const payload = await withQlikDoc(config.qlik, config.appId, async (doc) => {
    const [layout, objects] = await Promise.all([doc.getAppLayout(), doc.getAllInfos()]);

    return {
      extractedAt,
      appId: config.appId,
      appLayout: layout,
      objects
    };
  });

  await mkdir(config.outputDir, { recursive: true });
  const stamp = extractedAt.replace(/[:.]/g, "-");
  const outputFile = join(config.outputDir, `qlik-catalog-${config.appId}-${stamp}.json`);
  await writeFile(outputFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

  return {
    appId: config.appId,
    kind: "catalog",
    outputFile,
    objectCount: payload.objects.length,
    extractedAt
  };
}

export async function extractDataFromTemplate(
  qlikConfig: QlikConfig,
  template: ExtractionTemplate,
  options: { preview?: boolean } = {}
): Promise<DataExtractionResult> {
  const result = await withQlikDoc(qlikConfig, String(template.source.appId), async (doc): Promise<DataExtractionResult> => {
    const hyperCubeDef: QlikHyperCubeDef = {
      qDimensions: template.query.dimensions.map((d) => ({ qDef: { qFieldDefs: [d] } })),
      qMeasures: template.query.measures.map((m) => ({ qDef: { qDef: m } })),
      qInitialDataFetch: [{ qWidth: template.query.dimensions.length + template.query.measures.length, qHeight: template.query.pageSize }],
      qSuppressZero: false,
      qSuppressMissing: true
    };

    const sessionObject = await doc.createSessionObject({
      qInfo: { qType: "HyperCube" },
      qHyperCubeDef: hyperCubeDef
    });

    try {
      const layout = await sessionObject.getLayout() as unknown as { qHyperCube: QlikHyperCube };
      const qHyperCube = layout.qHyperCube;
      const totalRows = qHyperCube.qSize.qcy;
      const allDataPages: QlikDataPage[] = qHyperCube.qDataPages;

      // Se for uma prévia, retornamos apenas a primeira página de dados já obtida.
      if (options.preview) {
        return { kind: "data" as const, templateName: template.name, rowCount: allDataPages[0]?.qMatrix.length ?? 0, pages: 1, data: allDataPages };
      }
      const totalPages = Math.ceil(totalRows / template.query.pageSize);

      for (let i = 1; i < totalPages; i++) {
        const page = await sessionObject.getHyperCubeData("/qHyperCubeDef", [
          {
            qTop: i * template.query.pageSize,
            qLeft: 0,
            qWidth: qHyperCube.qSize.qcx,
            qHeight: template.query.pageSize
          }
        ]);
        allDataPages.push(page[0]);
      }

      return {
        kind: "data" as const,
        templateName: template.name,
        rowCount: totalRows,
        pages: totalPages,
        data: allDataPages
      };
    } finally {
      await doc.destroySessionObject(sessionObject.id);
    }
  });

  return result;
}
