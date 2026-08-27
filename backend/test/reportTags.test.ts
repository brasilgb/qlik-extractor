import { describe, expect, it } from "vitest";
import { JsonTooDeepError, assertJsonDepthWithinLimit, detectTags, substituteTags, substituteTagsGrouped } from "../src/reportTags.js";

describe("detectTags", () => {
  it("detecta uma Tag simples em valor de string", () => {
    const result = detectTags({ nome: "#nomeFilial" });
    expect(result.tags).toEqual([{ tag: "#nomeFilial", occurrenceCount: 1, firstJsonPath: "$.nome", templateOrder: 0 }]);
  });

  it("detecta Tags dentro de array, usando a convenção [*]", () => {
    const result = detectTags({ filiais: [{ nome: "#nomeFilial" }, { nome: "#nomeFilial" }] });
    expect(result.tags).toHaveLength(1);
    expect(result.tags[0]).toMatchObject({ tag: "#nomeFilial", occurrenceCount: 2, firstJsonPath: "$.filiais[*].nome" });
  });

  it("detecta Tags em estruturas profundamente aninhadas", () => {
    const result = detectTags({ a: { b: { c: [{ d: "#folha" }] } } });
    expect(result.tags[0]).toMatchObject({ tag: "#folha", firstJsonPath: "$.a.b.c[*].d" });
  });

  it("deduplica Tag repetida, preservando a ordem de primeira aparição", () => {
    const result = detectTags({
      atualizacao: "#dataAtualizacao",
      filiais: [{ nome: "#nomeFilial", faturamento: "#valorFaturamento" }]
    });
    expect(result.tags.map((t) => t.tag)).toEqual(["#dataAtualizacao", "#nomeFilial", "#valorFaturamento"]);
    expect(result.tags.map((t) => t.templateOrder)).toEqual([0, 1, 2]);
  });

  it("template sem nenhuma Tag retorna lista vazia", () => {
    const result = detectTags({ titulo: "Sem marcadores", valor: 42 });
    expect(result.tags).toEqual([]);
    expect(result.occurrences).toEqual([]);
  });

  it("classifica ocorrência como 'text' quando a Tag está embutida em um texto maior", () => {
    const result = detectTags({ descricao: "Faturamento da filial #nomeFilial" });
    expect(result.occurrences).toEqual([{ tag: "#nomeFilial", jsonPath: "$.descricao", mode: "text" }]);
  });

  it("aceita nomes em português e camelCase, ignora símbolos soltos que não formam uma Tag válida", () => {
    const result = detectTags({ a: "#meta_alcancada", b: "#DataChave", c: "apenas um # solto" });
    expect(result.tags.map((t) => t.tag).sort()).toEqual(["#DataChave", "#meta_alcancada"]);
  });
});

describe("assertJsonDepthWithinLimit", () => {
  it("não lança para JSON dentro do limite", () => {
    expect(() => assertJsonDepthWithinLimit({ a: { b: { c: 1 } } }, 5)).not.toThrow();
  });

  it("lança JsonTooDeepError quando o JSON excede a profundidade máxima", () => {
    let deep: unknown = "folha";
    for (let i = 0; i < 10; i++) deep = { nivel: deep };
    expect(() => assertJsonDepthWithinLimit(deep, 5)).toThrow(JsonTooDeepError);
  });
});

describe("substituteTags", () => {
  it("preserva o tipo numérico quando o valor é composto somente pela Tag", () => {
    const result = substituteTags({ faturamento: "#valorFaturamento" }, new Map([["#valorFaturamento", 225307.59]]));
    expect(result).toEqual({ faturamento: 225307.59 });
  });

  it("preserva boolean e null quando o valor é composto somente pela Tag", () => {
    const result = substituteTags(
      { ativo: "#ativo", observacao: "#observacao" },
      new Map<string, string | number | boolean | null>([
        ["#ativo", true],
        ["#observacao", null]
      ])
    );
    expect(result).toEqual({ ativo: true, observacao: null });
  });

  it("faz substituição textual quando a Tag está embutida em um texto maior", () => {
    const result = substituteTags(
      { descricao: "Faturamento da filial #nomeFilial" },
      new Map([["#nomeFilial", "Lajeado"]])
    );
    expect(result).toEqual({ descricao: "Faturamento da filial Lajeado" });
  });

  it("substitui Tags em todas as linhas de um array", () => {
    const result = substituteTags(
      { filiais: [{ nome: "#nomeFilial" }, { nome: "#nomeFilial" }] },
      new Map([["#nomeFilial", "Lajeado"]])
    );
    // Mesma Tag, mesmo valor resolvido em ambas as linhas — a granularidade
    // por linha real é responsabilidade de quem monta valuesByTag por grupo,
    // não desta função pura.
    expect(result).toEqual({ filiais: [{ nome: "Lajeado" }, { nome: "Lajeado" }] });
  });

  it("mantém a propriedade original do template intacta quando não há valor resolvido para a Tag", () => {
    const result = substituteTags({ faturamento: "#semLigacao" }, new Map());
    expect(result).toEqual({ faturamento: "#semLigacao" });
  });

  it("produz um JSON final válido preservando as demais propriedades do template", () => {
    const template = {
      atualizacao: "#dataAtualizacao",
      filiais: [{ nome: "#nomeFilial", faturamento: "#valorFaturamento", meta: "#valorMeta" }]
    };
    const result = substituteTags(
      template,
      new Map<string, string | number | boolean | null>([
        ["#dataAtualizacao", "2026-08-15T08:30:00-03:00"],
        ["#nomeFilial", "Lajeado"],
        ["#valorFaturamento", 225307.59],
        ["#valorMeta", 250000]
      ])
    );
    expect(result).toEqual({
      atualizacao: "2026-08-15T08:30:00-03:00",
      filiais: [{ nome: "Lajeado", faturamento: 225307.59, meta: 250000 }]
    });
    expect(() => JSON.stringify(result)).not.toThrow();
  });
});

describe("substituteTagsGrouped", () => {
  const template = {
    atualizacao: "#dataAtualizacao",
    filiais: [{ nome: "#nomeFilial", faturamento: "#valorFaturamento", meta: "#valorMeta" }]
  };

  it("expande um array em uma linha por linha de dados do Grupo (correio.md §19-20)", () => {
    const result = substituteTagsGrouped(
      template,
      new Map([["#dataAtualizacao", "2026-08-15T08:30:00-03:00"]]),
      new Map([
        [
          "FILIAIS",
          [
            new Map<string, string | number | boolean | null>([
              ["#nomeFilial", "Lajeado"],
              ["#valorFaturamento", 225307.59],
              ["#valorMeta", 250000]
            ]),
            new Map<string, string | number | boolean | null>([
              ["#nomeFilial", "Estrela"],
              ["#valorFaturamento", 198450.2],
              ["#valorMeta", 210000]
            ])
          ]
        ]
      ]),
      new Map([
        ["#nomeFilial", "FILIAIS"],
        ["#valorFaturamento", "FILIAIS"],
        ["#valorMeta", "FILIAIS"]
      ])
    );

    expect(result).toEqual({
      atualizacao: "2026-08-15T08:30:00-03:00",
      filiais: [
        { nome: "Lajeado", faturamento: 225307.59, meta: 250000 },
        { nome: "Estrela", faturamento: 198450.2, meta: 210000 }
      ]
    });
  });

  it("resolve Grupos diferentes de forma independente", () => {
    const result = substituteTagsGrouped(
      {
        filiais: [{ nome: "#nomeFilial" }],
        produtos: [{ nome: "#nomeProduto" }]
      },
      new Map(),
      new Map([
        ["FILIAIS", [new Map<string, string | number | boolean | null>([["#nomeFilial", "Lajeado"]])]],
        [
          "PRODUTOS",
          [
            new Map<string, string | number | boolean | null>([["#nomeProduto", "Caneta"]]),
            new Map<string, string | number | boolean | null>([["#nomeProduto", "Lápis"]])
          ]
        ]
      ]),
      new Map([
        ["#nomeFilial", "FILIAIS"],
        ["#nomeProduto", "PRODUTOS"]
      ])
    );

    expect(result).toEqual({
      filiais: [{ nome: "Lajeado" }],
      produtos: [{ nome: "Caneta" }, { nome: "Lápis" }]
    });
  });

  it("quando o Grupo não tem nenhuma linha, o array final fica vazio", () => {
    const result = substituteTagsGrouped(
      { filiais: [{ nome: "#nomeFilial" }] },
      new Map(),
      new Map([["FILIAIS", []]]),
      new Map([["#nomeFilial", "FILIAIS"]])
    );
    expect(result).toEqual({ filiais: [] });
  });

  it("array sem Tag de nenhum Grupo conhecido não é expandido, apenas mapeado", () => {
    const result = substituteTagsGrouped(
      { itens: [{ nome: "#semLigacao" }] },
      new Map(),
      new Map(),
      new Map()
    );
    expect(result).toEqual({ itens: [{ nome: "#semLigacao" }] });
  });
});
