import { describe, expect, it } from "vitest";
import { buildHyperCubeDefForGroup, coerceHyperCubeCell } from "../src/reportExecution.js";
import type { ReportTag } from "../src/database.js";

function tag(overrides: Partial<ReportTag>): ReportTag {
  return {
    id: 1,
    template_version_id: 1,
    tag: "#x",
    occurrence_count: 1,
    first_json_path: "$.x",
    template_order: 0,
    source_type: "expression",
    source_id: null,
    source_label: null,
    source_library_id: null,
    source_expression: "=1",
    source_format: null,
    sort_order: null,
    group_name: "G",
    status: "configured",
    updated_by: null,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides
  } as ReportTag;
}

describe("buildHyperCubeDefForGroup", () => {
  it("mantém qHeight alto quando o grupo tem 1 coluna (não estoura o limite de células do Qlik)", () => {
    const { def } = buildHyperCubeDefForGroup([tag({ source_expression: "=1" })]);
    expect(def.qInitialDataFetch[0].qWidth).toBe(1);
    expect(def.qInitialDataFetch[0].qHeight).toBe(10000);
  });

  it("reduz qHeight proporcionalmente ao número de colunas, para qWidth*qHeight nunca passar de 10.000 células", () => {
    // 12 colunas (regressão real: report com 1 dimensão + 1 field + 10 medidas
    // via expressão zerava porque qWidth 12 * qHeight fixo 10000 = 120.000
    // células, acima do limite do Qlik Engine — Qlik devolve qDataPages vazio
    // sem erro, o que parecia "as Tags não estão ligando".
    const tags: ReportTag[] = [
      tag({ tag: "#dim", source_type: "dimension", source_library_id: "libId", source_expression: null }),
      ...Array.from({ length: 11 }, (_, i) => tag({ tag: `#m${i}`, source_expression: `=${i}` }))
    ];
    const { def } = buildHyperCubeDefForGroup(tags);
    const { qWidth, qHeight } = def.qInitialDataFetch[0];
    expect(qWidth).toBe(12);
    expect(qWidth * qHeight).toBeLessThanOrEqual(10000);
    expect(qHeight).toBe(Math.floor(10000 / 12));
  });
});

describe("coerceHyperCubeCell", () => {
  it("usa qNum para measure com número válido", () => {
    const value = coerceHyperCubeCell({ qNum: 225307.59, qText: "225307,59" }, tag({ source_type: "measure" }));
    expect(value).toBe(225307.59);
  });

  it("usa qText para expression, mesmo quando qNum é um número válido (ex.: serial de data)", () => {
    // Regressão: `=vDataCarga` chega com qNum = serial interna do Qlik
    // (46252.66...) mas qText já formatado ("18/08/2026 16:04:26") — o
    // operador espera o texto, não a serial.
    const value = coerceHyperCubeCell(
      { qNum: 46252.66974537037, qText: "18/08/2026 16:04:26" },
      tag({ source_type: "expression" })
    );
    expect(value).toBe("18/08/2026 16:04:26");
  });

  it("usa qText para expression quando qNum vem como a string 'NaN' (não o NaN numérico do JS)", () => {
    // Regressão: `Replace(valor, ',', '.')` faz o Qlik tratar a medida como
    // texto — qNum chega como a STRING "NaN", que `Number.isNaN(cell.qNum)`
    // não detecta (só pega o NaN numérico de fato), então o código antigo
    // devolvia a string "NaN" literal em vez do valor real em qText.
    const value = coerceHyperCubeCell(
      { qNum: "NaN" as unknown as number, qText: "0.35901882708318" },
      tag({ source_type: "expression" })
    );
    expect(value).toBe("0.35901882708318");
  });

  it("usa qText para field e dimension", () => {
    expect(coerceHyperCubeCell({ qNum: 30, qText: "30-BARFRAN" }, tag({ source_type: "field" }))).toBe("30-BARFRAN");
    expect(coerceHyperCubeCell({ qNum: 30, qText: "30-BARFRAN" }, tag({ source_type: "dimension" }))).toBe("30-BARFRAN");
  });
});
