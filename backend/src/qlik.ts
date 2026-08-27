import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import enigma from "enigma.js";
import WebSocket, { type ClientOptions } from "ws";

export interface QlikConfig {
  host: string;
  certPath: string;
  serverName: string;
  userDirectory: string;
  userId: string;
}

/**
 * Monta a URL de conexão WebSocket com o Qlik Engine a partir de host e porta
 * armazenados separadamente (correio.md: "o backend deverá montar a conexão
 * equivalente a: wss://bi2.gruposolar.com.br:4747"). `host` deve ser apenas o
 * endereço do servidor, sem protocolo — nunca aceitar https:// já embutido.
 */
export function buildQlikWsUrl(connection: { host: string; port: number; virtual_proxy?: string | null }): string {
  const bareHost = connection.host.replace(/^(https?|wss?):\/\//i, "").replace(/\/+$/, "");
  const proxySegment = connection.virtual_proxy ? `/${connection.virtual_proxy.replace(/^\/+|\/+$/g, "")}` : "";
  return `wss://${bareHost}:${connection.port}${proxySegment}/app/`;
}

/** Converte uma linha `connections` persistida em `QlikConfig`. */
export function qlikConfigFromConnection(connection: {
  host: string;
  port: number;
  virtual_proxy?: string | null;
  cert_path: string;
  server_name: string;
  user_directory: string;
  user_id: string;
}): QlikConfig {
  return {
    host: buildQlikWsUrl(connection),
    certPath: connection.cert_path,
    serverName: connection.server_name,
    userDirectory: connection.user_directory,
    userId: connection.user_id
  };
}

export interface QlikDocListEntry {
  qDocId: string;
  qDocName: string;
  qTitle?: string;
}

// Uma dimensão/medida do hipercubo pode ser definida inline (`qDef`, usada
// para campos e expressões) ou referenciar uma master dimension/measure já
// cadastrada no Qlik pelo seu `qLibraryId` (correio.md §15-16: "não copiar a
// expressão... não reescrever a expressão da master measure").
export interface QlikHyperCubeDimension {
  qDef?: { qFieldDefs: string[] };
  qLibraryId?: string;
  qType?: string;
}

export interface QlikHyperCubeMeasure {
  qDef?: { qDef: string };
  qLibraryId?: string;
  qType?: string;
}

export interface QlikHyperCubeDef {
  qDimensions: QlikHyperCubeDimension[];
  qMeasures: QlikHyperCubeMeasure[];
  qInitialDataFetch: Array<{ qWidth: number; qHeight: number }>;
  qSuppressZero: boolean;
  qSuppressMissing: boolean;
}

export interface QlikNxCell {
  qText: string;
  qNum: number | null;
  qElemNumber: number;
  /**
   * Estado de seleção do valor: "S" selecionado, "O" possível, "L" travado,
   * "A" alternativo, "XS" excluído (estava selecionado), "X" excluído. Usado
   * para descartar linhas de dimensão fora da seleção atual mesmo com
   * `qSuppressMissing`/`qSuppressZero` desligados (ver `buildHyperCubeDefForGroup`
   * em reportExecution.ts — precisam ficar desligados para não sumir com
   * medidas textuais, então filtrar por `qState` é o jeito de ainda respeitar
   * uma seleção de campo aplicada por um Job).
   */
  qState?: string;
}

export interface QlikDataPage {
  qMatrix: QlikNxCell[][];
  qArea: { qLeft: number; qTop: number; qWidth: number; qHeight: number };
}

export interface QlikHyperCube {
  qSize: { qcx: number; qcy: number };
  qDataPages: QlikDataPage[];
}

export interface QlikGenericObject {
  id: string;
  getLayout(): Promise<Record<string, unknown>>;
  getHyperCubeData(
    path: string,
    pages: Array<{ qTop: number; qLeft: number; qWidth: number; qHeight: number }>
  ): Promise<QlikDataPage[]>;
}

export interface QlikField {
  selectValues(
    values: Array<{ qText: string; qIsNumeric?: boolean; qNumber?: number }>,
    toggleMode: boolean,
    softLock: boolean
  ): Promise<boolean>;
  clear(): Promise<boolean>;
}

export interface QlikDoc {
  getAppLayout(): Promise<Record<string, unknown>>;
  getAllInfos(): Promise<Array<{ qId: string; qType: string }>>;
  createSessionObject(definition: Record<string, unknown>): Promise<QlikGenericObject>;
  destroySessionObject(id: string): Promise<boolean>;
  getField(fieldName: string): Promise<QlikField>;
  clearAll(lockedAlso?: boolean): Promise<void>;
}

export interface QlikGlobal {
  engineVersion(): Promise<{ qComponentVersion: string }>;
  openDoc(appId: string): Promise<QlikDoc>;
  getDocList(): Promise<QlikDocListEntry[]>;
  getDocList(): Promise<QlikDocListEntry[]>;
}

export interface QlikSession {
  open<T = QlikGlobal>(): Promise<T>;
  close(code?: number, reason?: string): Promise<void>;
}

type ClientOptionsWithServername = Omit<ClientOptions, "checkServerIdentity"> & {
  servername?: string;
  checkServerIdentity?: (servername: string, cert: unknown) => Error | undefined;
};

const require = createRequire(import.meta.url);
const qixSchema = require("enigma.js/schemas/12.936.0.json") as Record<string, unknown>;

function userHeader(config: QlikConfig): string {
  return `UserDirectory=${config.userDirectory}; UserId=${config.userId}`;
}

export function createQlikSession(config: QlikConfig): QlikSession {
  let cert, key, ca;
  try {
    cert = readFileSync(join(config.certPath, "client.pem"));
    key = readFileSync(join(config.certPath, "client_key.pem"));
    ca = readFileSync(join(config.certPath, "root.pem"));
  } catch (error) {
    // Lança um erro genérico para não expor detalhes dos caminhos dos arquivos.
    throw new Error("Falha ao ler os certificados Qlik. Verifique a configuração da conexão.");
  }

  return enigma.create({
    schema: qixSchema,
    url: config.host,
    createSocket: (url: string) => {
      const socketOptions: ClientOptionsWithServername = {
        ca,
        cert,
        key,
        servername: config.serverName,
        // Validação padrão do Node: a cadeia é verificada contra `ca` (root.pem) e o
        // identity check confere o hostname/SAN do certificado contra `servername`.
        // Não sobrescrever checkServerIdentity aqui — isso reabriria brecha de MITM.
        headers: {
          "X-Qlik-User": userHeader(config)
        }
      };

      return new WebSocket(url, socketOptions as ClientOptions) as unknown as globalThis.WebSocket;
    }
  }) as unknown as QlikSession;
}

export async function withQlikGlobal<T>(
  config: QlikConfig,
  run: (global: QlikGlobal) => Promise<T>
): Promise<T> {
  const session = createQlikSession(config);
  const global = await session.open();

  try {
    return await run(global);
  } finally {
    await session.close();
  }
}

export async function withQlikDoc<T>(
  config: QlikConfig,
  appId: string,
  run: (doc: QlikDoc) => Promise<T>
): Promise<T> {
  return withQlikGlobal(config, async (global) => {
    try {
      const doc = await global.openDoc(appId);
      return await run(doc);
    } catch (error) {
      throw new Error(`Falha ao abrir o aplicativo Qlik com appId: ${appId}. Verifique se o aplicativo existe e se as permissões estão corretas.`);
    }
  });
}

// ---------------------------------------------------------------------------
// Catálogo por tipo de origem (correio.md §14-17, §25) — usado pelo modal de
// ligação de Tags para listar campos/dimensões/medidas mestre reais do app,
// e para validar uma expressão Qlik por meio de uma prévia.
// ---------------------------------------------------------------------------

export interface CatalogField {
  id: string; // nome técnico do campo — persistido como source_id
  name: string;
}

export interface CatalogDimension {
  qLibraryId: string;
  title: string;
  description: string | null;
  tags: string[];
}

export interface CatalogMeasure {
  qLibraryId: string;
  title: string;
  description: string | null;
  tags: string[];
  numFormat: Record<string, unknown> | null;
}

function matchesQuery(name: string, q?: string): boolean {
  if (!q) return true;
  return name.toLowerCase().includes(q.toLowerCase());
}

export async function getFieldList(config: QlikConfig, appId: string, options: { q?: string } = {}): Promise<CatalogField[]> {
  return withQlikDoc(config, appId, async (doc) => {
    const sessionObject = await doc.createSessionObject({
      qInfo: { qType: "FieldList" },
      qFieldListDef: {
        qShowSystem: false,
        qShowSrcTables: true,
        qShowSemantic: true,
        qShowDerivedFields: false
      }
    });
    try {
      const layout = (await sessionObject.getLayout()) as unknown as {
        qFieldList: { qItems: Array<{ qName: string }> };
      };
      const items = layout.qFieldList?.qItems ?? [];
      return items
        .map((item) => ({ id: item.qName, name: item.qName }))
        .filter((field) => matchesQuery(field.name, options.q))
        .sort((a, b) => a.name.localeCompare(b.name));
    } finally {
      await doc.destroySessionObject(sessionObject.id);
    }
  });
}

export async function getMasterDimensions(config: QlikConfig, appId: string, options: { q?: string } = {}): Promise<CatalogDimension[]> {
  return withQlikDoc(config, appId, async (doc) => {
    const sessionObject = await doc.createSessionObject({
      qInfo: { qType: "DimensionList" },
      qDimensionListDef: {
        qType: "dimension",
        qData: { title: "/qDim/title", tags: "/tags" }
      }
    });
    try {
      const layout = (await sessionObject.getLayout()) as unknown as {
        qDimensionList: {
          qItems: Array<{
            qInfo: { qId: string };
            qMeta?: { title?: string; description?: string; tags?: string[] };
            qData?: { title?: string; tags?: string[] };
          }>;
        };
      };
      const items = layout.qDimensionList?.qItems ?? [];
      return items
        .map((item) => ({
          qLibraryId: item.qInfo.qId,
          title: item.qData?.title ?? item.qMeta?.title ?? item.qInfo.qId,
          description: item.qMeta?.description ?? null,
          tags: item.qMeta?.tags ?? item.qData?.tags ?? []
        }))
        .filter((dimension) => matchesQuery(dimension.title, options.q))
        .sort((a, b) => a.title.localeCompare(b.title));
    } finally {
      await doc.destroySessionObject(sessionObject.id);
    }
  });
}

export async function getMasterMeasures(config: QlikConfig, appId: string, options: { q?: string } = {}): Promise<CatalogMeasure[]> {
  return withQlikDoc(config, appId, async (doc) => {
    const sessionObject = await doc.createSessionObject({
      qInfo: { qType: "MeasureList" },
      qMeasureListDef: {
        qType: "measure",
        // Diferente de uma dimensão mestre (cujo `qDim` interno já tem
        // `title`), o objeto interno de uma medida mestre é `qMeasure`, que
        // não tem campo `title` — o rótulo fica em `qLabel`. Buscar
        // `/qMeasure/title` (inexistente) sempre voltava string vazia, o que
        // mascarava o fallback para `qMeta.title` (`??` não cai para o
        // fallback em cima de "", só em cima de null/undefined).
        // O mecanismo de `qData` do Qlik só extrai valores-folha (escalares) —
        // pedir o objeto `qNumFormat` inteiro por um único ponteiro sempre
        // volta vazio. Pega os subcampos que interessam individualmente e
        // remonta o objeto abaixo.
        qData: {
          label: "/qMeasure/qLabel",
          tags: "/tags",
          numFormatType: "/qMeasure/qNumFormat/qType",
          numFormatFmt: "/qMeasure/qNumFormat/qFmt",
          numFormatDec: "/qMeasure/qNumFormat/qDec"
        }
      }
    });
    try {
      const layout = (await sessionObject.getLayout()) as unknown as {
        qMeasureList: {
          qItems: Array<{
            qInfo: { qId: string };
            qMeta?: { title?: string; description?: string; tags?: string[] };
            qData?: {
              label?: string;
              tags?: string[];
              numFormatType?: string;
              numFormatFmt?: string;
              numFormatDec?: boolean;
            };
          }>;
        };
      };
      const items = layout.qMeasureList?.qItems ?? [];
      return items
        .map((item) => ({
          qLibraryId: item.qInfo.qId,
          title: item.qMeta?.title || item.qData?.label || item.qInfo.qId,
          description: item.qMeta?.description ?? null,
          tags: item.qMeta?.tags ?? item.qData?.tags ?? [],
          numFormat: item.qData?.numFormatType
            ? { qType: item.qData.numFormatType, qFmt: item.qData.numFormatFmt ?? "", qDec: item.qData.numFormatDec ?? false }
            : null
        }))
        .filter((measure) => matchesQuery(measure.title, options.q))
        .sort((a, b) => a.title.localeCompare(b.title));
    } finally {
      await doc.destroySessionObject(sessionObject.id);
    }
  });
}

/**
 * Executa um hipercubo Qlik arbitrário (dimensões/medidas já resolvidas a
 * partir das Tags de um Grupo — correio.md §19-20) e devolve as linhas
 * (`qMatrix`) de todas as páginas de dados, na ordem: dimensões seguidas de
 * medidas, igual à ordem de `hyperCubeDef.qDimensions`/`qMeasures`.
 */
/**
 * Executa um hipercubo contra um `doc` já aberto — usado quando várias
 * chamadas precisam compartilhar a mesma sessão Qlik (ex.: um Job com
 * seleções de campo aplicadas antes de rodar vários hipercubos do mesmo
 * Report, ver `applyFieldSelections`). `getHyperCubeRows` abaixo é o atalho
 * de uma sessão descartável só para esta chamada (comportamento anterior,
 * preservado).
 */
export async function getHyperCubeRowsFromDoc(doc: QlikDoc, hyperCubeDef: QlikHyperCubeDef): Promise<QlikNxCell[][]> {
  const sessionObject = await doc.createSessionObject({
    qInfo: { qType: "HyperCube" },
    qHyperCubeDef: hyperCubeDef
  });
  try {
    const layout = (await sessionObject.getLayout()) as unknown as { qHyperCube: QlikHyperCube };
    const pages = layout.qHyperCube?.qDataPages ?? [];
    return pages.flatMap((page) => page.qMatrix);
  } finally {
    await doc.destroySessionObject(sessionObject.id);
  }
}

export async function getHyperCubeRows(
  config: QlikConfig,
  appId: string,
  hyperCubeDef: QlikHyperCubeDef
): Promise<QlikNxCell[][]> {
  return withQlikDoc(config, appId, (doc) => getHyperCubeRowsFromDoc(doc, hyperCubeDef));
}

/**
 * Seleção de campo real no Qlik (`doc.field(nome).selectValues(...)`) — usada
 * pelos Parâmetros/Filtros de um Job (correio.md módulo 2) para filtrar a
 * extração antes de rodar os hipercubos das Tags. A seleção é "soft"
 * (terceiro argumento `true`) para não travar em confirmação de lock. Uma
 * lista de valores vazia limpa a seleção do campo em vez de selecioná-lo.
 *
 * Manda `qIsNumeric`/`qNumber` junto com `qText` quando o valor parece
 * numérico: o Engine casa seleção em campo numérico pelo valor numérico, não
 * pelo texto formatado — só `qText` "casava" só quando o texto exibido
 * batia byte a byte com a representação interna do campo, e falhava
 * silenciosamente (devolvia sucesso, mas nada ficava selecionado de fato)
 * sempre que o campo tinha alguma formatação numérica na exibição. Bug real
 * de produção: um parâmetro fixo filtrando Departamento = "5" não filtrava
 * nada, e o Job devolvia todos os departamentos.
 */
export async function applyFieldSelections(
  doc: QlikDoc,
  selections: Array<{ field: string; values: string[] }>
): Promise<void> {
  for (const selection of selections) {
    const field = await doc.getField(selection.field);
    if (selection.values.length === 0) {
      await field.clear();
      continue;
    }
    await field.selectValues(
      selection.values.map((value) => {
        const asNumber = Number(value);
        return value.trim() !== "" && Number.isFinite(asNumber)
          ? { qText: value, qIsNumeric: true, qNumber: asNumber }
          : { qText: value };
      }),
      false,
      true
    );
  }
}

/**
 * Avalia uma expressão Qlik como uma prévia (correio.md §17, §27): monta um
 * hypercube temporário com a expressão como única medida (sem dimensões),
 * lê a primeira célula e destrói o objeto de sessão. Nunca persiste nem
 * concatena a expressão com nenhum outro texto do usuário.
 */
export async function evaluateExpressionFromDoc(doc: QlikDoc, expression: string): Promise<{ qNum: number | null; qText: string }> {
  const sessionObject = await doc.createSessionObject({
    qInfo: { qType: "HyperCube" },
    qHyperCubeDef: {
      qDimensions: [],
      qMeasures: [{ qDef: { qDef: expression } }],
      qInitialDataFetch: [{ qWidth: 1, qHeight: 1 }]
    }
  });
  try {
    const layout = (await sessionObject.getLayout()) as unknown as { qHyperCube: QlikHyperCube };
    const cell = layout.qHyperCube.qDataPages[0]?.qMatrix[0]?.[0];
    if (!cell) {
      throw new Error("Expressão não retornou nenhum valor.");
    }
    return { qNum: cell.qNum, qText: cell.qText };
  } catch {
    throw new Error("Expressão inválida ou não pôde ser avaliada no Qlik.");
  } finally {
    await doc.destroySessionObject(sessionObject.id);
  }
}

export async function evaluateExpression(config: QlikConfig, appId: string, expression: string): Promise<{ qNum: number | null; qText: string }> {
  return withQlikDoc(config, appId, (doc) => evaluateExpressionFromDoc(doc, expression));
}
