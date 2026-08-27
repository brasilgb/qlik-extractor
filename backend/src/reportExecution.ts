/**
 * Núcleo de resolução de um Report (correio.md §7, §19-20, §27, e módulo 2
 * "A execução manual deverá utilizar exatamente o mesmo serviço interno
 * utilizado pelas Tasks agendadas. Não devem existir duas implementações
 * diferentes do processo de extração.").
 *
 * Extraído de `server.ts` para ser reaproveitado tanto pelas rotas HTTP
 * avulsas (`/api/reports/:id/execute`, `/api/reports/:id/preview`) quanto
 * pelo `jobExecutor.ts` (execução de Job, manual ou agendada via Task).
 */
import type {
  App,
  Connection,
  Database,
  DbClient,
  Report,
  ReportTag,
  ReportTemplateVersion
} from "./database.js";
import {
  getAppById,
  getReportById,
  getTemplateVersionById,
  listReportTagsByTemplateVersion
} from "./database.js";
import {
  getHyperCubeRows,
  getHyperCubeRowsFromDoc,
  type QlikDoc,
  type QlikHyperCubeDef
} from "./qlik.js";
import { substituteTagsGrouped, type SubstitutionValue } from "./reportTags.js";

/**
 * Constrói a definição de um Hipercubo Qlik para um grupo de tags.
 */
export function buildHyperCubeDefForGroup(groupTags: ReportTag[]): {
  def: QlikHyperCubeDef;
  // Quantidade de colunas de dimensão (sempre as primeiras do hipercubo) —
  // usado para filtrar, pelo `qState`, linhas excluídas por uma seleção de
  // campo aplicada pelo Job (ver resolveTagRows em reportExecution.ts).
  dimensionCount: number;
  // Uma Tag por coluna do hipercubo, na mesma ordem de qDimensions + qMeasures
  // (dimensões primeiro) — usado para religar cada célula da linha à Tag certa
  // depois que os dados voltam do Qlik.
  columnTags: ReportTag[];
} {
  const dimensions: QlikHyperCubeDef["qDimensions"] = [];
  const measures: QlikHyperCubeDef["qMeasures"] = [];
  const dimensionTags: ReportTag[] = [];
  const measureTags: ReportTag[] = [];

  // Ordena as tags pela `sort_order` para garantir a ordem das colunas no hypercube
  const sortedTags = [...groupTags].sort((a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999));

  for (const tag of sortedTags) {
    if (tag.source_type === "field") {
      const definition = tag.source_id ?? undefined;
      if (definition) {
        dimensions.push({ qDef: { qFieldDefs: [definition] } });
        dimensionTags.push(tag);
      }
    } else if (tag.source_type === "dimension") {
      const definition = tag.source_library_id ?? undefined;
      if (definition) {
        dimensions.push({ qLibraryId: definition, qType: "dimension" });
        dimensionTags.push(tag);
      }
    } else if (tag.source_type === "measure") {
      const definition = tag.source_library_id ?? undefined;
      if (definition) {
        measures.push({ qLibraryId: definition, qType: "measure" });
        measureTags.push(tag);
      }
    } else if (tag.source_type === "expression") {
      const definition = tag.source_expression ?? undefined;
      if (definition) {
        measures.push({ qDef: { qDef: definition } });
        measureTags.push(tag);
      }
    }
  }

  // O Qlik Engine limita a página de `qInitialDataFetch` a ~10.000 células
  // (qWidth × qHeight) — pedir mais que isso não gera erro, só devolve
  // qDataPages vazio silenciosamente (era exatamente o que zerava grupos com
  // várias colunas: 12 colunas × qHeight 10000 fixo = 120.000 células).
  // Distribui esse orçamento de 10k células entre as colunas do grupo.
  const columnCount = dimensions.length + measures.length;
  const qHeight = columnCount > 0 ? Math.max(1, Math.floor(10000 / columnCount)) : 10000;

  return {
    def: {
      qDimensions: dimensions,
      qMeasures: measures,
      qInitialDataFetch: [{ qWidth: columnCount, qHeight }],
      qSuppressZero: false,
      // false (não true): medidas/expressões que devolvem texto (ex.:
      // `Replace(valor, ',', '.')` para trocar separador decimal) chegam com
      // qNum = NaN mesmo tendo um qText válido — o Qlik as trata como
      // "ausentes", e com qSuppressMissing:true a linha inteira some do
      // hipercubo mesmo com dado real disponível (correio.md §19-20 exige
      // uma linha por combinação de dimensão, não a supressão de linhas com
      // medida textual).
      qSuppressMissing: false
    },
    dimensionCount: dimensions.length,
    columnTags: [...dimensionTags, ...measureTags]
  };
}

/**
 * Converte o valor bruto de uma célula do hipercubo Qlik para o tipo de
 * substituição de uma Tag (correio.md §7): apenas medidas ligadas a um
 * objeto mestre do Qlik (`source_type: "measure"`) preservam o tipo
 * numérico — campos, dimensões e expressões usam o texto formatado
 * (`qText`), que é o que o operador normalmente espera ver.
 *
 * Expressões (`source_type: "expression"`) ficam de fora do caminho
 * numérico de propósito: é comum escrevê-las como `Replace(valor, ',', '.')`
 * para trocar separador decimal, ou para formatar datas/timestamps (ex.:
 * `=vDataCarga`) — em ambos os casos o Qlik trata o resultado como texto e
 * `qNum` chega como a string `"NaN"` (não o `NaN` numérico do JS — por isso
 * `Number.isNaN(cell.qNum)` não pegava esse caso) ou como a serial numérica
 * interna da data, nunca o valor "humano" que a expressão foi escrita para
 * produzir.
 */
export function coerceHyperCubeCell(cell: { qNum: number | null; qText: string }, tag: ReportTag): SubstitutionValue {
  if (tag.source_type === "measure" && typeof cell.qNum === "number" && !Number.isNaN(cell.qNum)) {
    return cell.qNum;
  }
  return cell.qText ?? null;
}

/**
 * Resolve todas as Tags de uma versão de template contra o Qlik real e
 * devolve o JSON final substituído (correio.md §7, §19-20) — núcleo
 * compartilhado por `/execute`, `/preview` e `jobExecutor.ts`.
 *
 * @param doc Quando informado, reusa esta sessão Qlik já aberta (e já com as
 *   seleções do Job aplicadas, se houver) em vez de abrir uma sessão nova por
 *   hipercubo — necessário para que os filtros de um Job valham para todos os
 *   grupos da mesma execução. Quando omitido (uso avulso de `/execute` e
 *   `/preview` na tela do Report), cada hipercubo abre e fecha sua própria
 *   sessão, como antes.
 */
export async function resolveReportJson(
  database: DbClient,
  qlikConfig: { host: string; certPath: string; serverName: string; userDirectory: string; userId: string },
  report: Report,
  templateVersion: ReportTemplateVersion,
  fullApp: App & { connection: Connection },
  runIdForTag: number | null,
  doc?: QlikDoc
): Promise<{ finalJson: unknown; maxGroupRowCount: number }> {
  const tags = await listReportTagsByTemplateVersion(database, templateVersion.id);
  const valuesByTag = new Map<string, SubstitutionValue>();
  const extractionTimestamp = new Date().toISOString();

  // 1. Resolve tags do tipo "application"
  for (const tag of tags.filter((t) => t.source_type === "application")) {
    if (tag.source_id === "application_id") valuesByTag.set(tag.tag, fullApp.qlik_app_id);
    if (tag.source_id === "application_name") valuesByTag.set(tag.tag, fullApp.name);
    if (tag.source_id === "extraction_timestamp") valuesByTag.set(tag.tag, extractionTimestamp);
    if (tag.source_id === "report_id") valuesByTag.set(tag.tag, report.id);
    if (tag.source_id === "run_id") valuesByTag.set(tag.tag, runIdForTag);
  }

  const qlikAppId = fullApp.qlik_app_id;

  /**
   * Monta o hipercubo de um conjunto de Tags (um Grupo, ou um único Tag
   * escalar fora de qualquer Grupo) e devolve uma linha por linha de
   * dados retornada pelo Qlik, já religada ao nome de cada Tag.
   */
  async function resolveTagRows(groupTagList: ReportTag[]): Promise<Array<Map<string, SubstitutionValue>>> {
    const { def, dimensionCount, columnTags } = buildHyperCubeDefForGroup(groupTagList);
    if (columnTags.length === 0) return [];
    const matrix = doc ? await getHyperCubeRowsFromDoc(doc, def) : await getHyperCubeRows(qlikConfig, qlikAppId, def);
    // `qSuppressMissing`/`qSuppressZero` ficam desligados (ver
    // buildHyperCubeDefForGroup) para não sumir com medidas textuais — mas
    // isso também devolve valores de dimensão excluídos por uma seleção de
    // campo do Job (ex.: um parâmetro fixo restringindo Departamento a "5").
    // Sem este filtro, linhas de outros departamentos vazavam pro JSON final
    // mesmo com a seleção aplicada corretamente no Qlik.
    const rows = matrix.filter((row) =>
      row.slice(0, dimensionCount).every((cell) => cell.qState !== "X" && cell.qState !== "XS")
    );
    return rows.map((row) => {
      const rowValues = new Map<string, SubstitutionValue>();
      columnTags.forEach((tag, index) => {
        const cell = row[index];
        if (cell) rowValues.set(tag.tag, coerceHyperCubeCell(cell, tag));
      });
      return rowValues;
    });
  }

  // 2. Agrupa tags por `groupName` para construir os Hipercubos (correio.md §19-20:
  // Tags do mesmo grupo formam as linhas de um array repetível do JSON final).
  const tagsByGroup = new Map<string, ReportTag[]>();
  for (const tag of tags.filter((t) => t.group_name && t.source_type !== "application")) {
    const groupName = tag.group_name as string;
    if (!tagsByGroup.has(groupName)) {
      tagsByGroup.set(groupName, []);
    }
    tagsByGroup.get(groupName)!.push(tag);
  }

  const groupRows = new Map<string, Array<Map<string, SubstitutionValue>>>();
  const tagToGroup = new Map<string, string>();
  let maxGroupRowCount = 0;
  for (const [groupName, groupTagList] of tagsByGroup) {
    for (const tag of groupTagList) tagToGroup.set(tag.tag, groupName);
    const rows = await resolveTagRows(groupTagList);
    groupRows.set(groupName, rows);
    maxGroupRowCount = Math.max(maxGroupRowCount, rows.length);
  }

  // 2b. Tags de Field/Dimension/Measure/Expression sem Grupo são escalares
  // (um único valor, fora de qualquer array repetível) — resolvidas como
  // uma linha única e aplicadas diretamente ao valuesByTag.
  // Cada Tag sem Grupo é resolvida no seu próprio hipercubo, isolada das
  // demais — combiná-las em um único hipercubo misturaria um Field (que tem
  // muitos valores possíveis) com Measures/Expressions escalares, mudando a
  // granularidade da consulta: o Field vira dimensão e `qSuppressMissing`
  // pode descartar todas as linhas quando alguma medida não tem valor para
  // aquela combinação. Um hipercubo por Tag garante que cada uma seja lida
  // no seu próprio contexto "total" (ou filtrada pelas seleções de um Job).
  const ungroupedTags = tags.filter((t) => !t.group_name && t.source_type && t.source_type !== "application");
  for (const tag of ungroupedTags) {
    const [row] = await resolveTagRows([tag]);
    if (row) for (const [tagName, value] of row) valuesByTag.set(tagName, value);
  }

  // 3. Substitui as tags no JSON do template, expandindo os arrays cujos
  // itens pertencem a um Grupo com dados reais do Qlik.
  const finalJson = substituteTagsGrouped(templateVersion.original_json, valuesByTag, groupRows, tagToGroup);

  return { finalJson, maxGroupRowCount };
}

export type LoadReportForExecutionError = { code: 404 | 400; error: string };
export type LoadReportForExecutionResult =
  | { error: LoadReportForExecutionError }
  | { report: Report; templateVersion: ReportTemplateVersion; fullApp: App & { connection: Connection } };

function notFoundError(error: string): LoadReportForExecutionError {
  return { code: 404, error };
}
function badRequestError(error: string): LoadReportForExecutionError {
  return { code: 400, error };
}

/**
 * Busca e valida as entidades comuns a `/execute`, `/preview` e a execução
 * de um Job: o Report, a versão de template ativa e o aplicativo Qlik ligado
 * a ele.
 */
export async function loadReportForExecution(database: Database, reportId: number): Promise<LoadReportForExecutionResult> {
  const report = await getReportById(database, reportId);
  if (!report) {
    return { error: notFoundError(`Report com ID ${reportId} não encontrado.`) };
  }
  if (report.status !== "valid" && report.status !== "published") {
    return {
      error: badRequestError(`O Report precisa estar com status 'valid' ou 'published'. Status atual: ${report.status}`)
    };
  }
  if (!report.active_template_version_id) {
    return { error: badRequestError("Nenhuma versão de template ativa para este report.") };
  }
  const templateVersion = await getTemplateVersionById(database, report.active_template_version_id);
  if (!templateVersion) {
    return { error: notFoundError("Versão de template ativa não encontrada.") };
  }
  const fullApp = await getAppById(database, report.app_id);
  if (!fullApp || !fullApp.enabled) {
    return { error: badRequestError("Aplicativo do report não encontrado ou desabilitado.") };
  }
  return { report, templateVersion, fullApp };
}
