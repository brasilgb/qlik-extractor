/**
 * Detecção e substituição de marcadores #tag em templates JSON de Report
 * (correio.md, seções 6-7, 24). O template é qualquer JSON — não há schema
 * fixo — as Tags são os marcadores `#nomeDaTag` encontrados recursivamente em
 * valores string. Nada aqui executa conteúdo do arquivo: apenas percorre a
 * árvore e faz correspondência de regex/substituição de texto.
 */

// Convenção segura: começa com letra ou "_", seguido de letras/números/"_".
// Cobre nomes em português e camelCase (ex.: #nomeFilial, #meta_alcancada, #DataChave).
export const TAG_REGEX = /#[A-Za-z_][A-Za-z0-9_]*/g;

export class JsonTooDeepError extends Error {
  constructor(maxDepth: number) {
    super(`JSON do template excede a profundidade máxima permitida (${maxDepth}).`);
    this.name = "JsonTooDeepError";
  }
}

/**
 * Garante que o JSON não ultrapasse uma profundidade máxima de aninhamento
 * (correio.md §28: "validar tamanho e profundidade do JSON"). Lança
 * JsonTooDeepError se exceder — o chamador decide como responder ao usuário.
 */
export function assertJsonDepthWithinLimit(value: unknown, maxDepth = 20): void {
  function walk(node: unknown, depth: number): void {
    if (depth > maxDepth) {
      throw new JsonTooDeepError(maxDepth);
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
    } else if (node !== null && typeof node === "object") {
      for (const value of Object.values(node as Record<string, unknown>)) {
        walk(value, depth + 1);
      }
    }
  }
  walk(value, 0);
}

export interface TagOccurrence {
  tag: string;
  jsonPath: string;
  /** "value": a string é exatamente a tag; "text": a tag aparece dentro de um texto maior. */
  mode: "value" | "text";
}

export interface DetectedTag {
  tag: string;
  occurrenceCount: number;
  firstJsonPath: string;
  /** Ordem de primeira aparição no template (0-based) — usada para ordenar a tela de Tags. */
  templateOrder: number;
}

export interface TagDetectionResult {
  tags: DetectedTag[];
  occurrences: TagOccurrence[];
}

/**
 * Percorre recursivamente objetos, arrays e strings do template e detecta
 * todos os marcadores #tag. Arrays usam o segmento `[*]` no jsonPath
 * (convenção do correio.md §24: "$.filiais[*].nome") já que a mesma Tag pode
 * aparecer em várias linhas de um array repetível.
 */
export function detectTags(json: unknown): TagDetectionResult {
  const occurrences: TagOccurrence[] = [];
  const firstSeenOrder: string[] = [];
  const firstJsonPathByTag = new Map<string, string>();

  function visitString(value: string, jsonPath: string): void {
    const matches = value.match(TAG_REGEX);
    if (!matches) return;

    for (const tag of matches) {
      const mode: TagOccurrence["mode"] = value === tag ? "value" : "text";
      occurrences.push({ tag, jsonPath, mode });
      if (!firstJsonPathByTag.has(tag)) {
        firstJsonPathByTag.set(tag, jsonPath);
        firstSeenOrder.push(tag);
      }
    }
  }

  function walk(node: unknown, jsonPath: string): void {
    if (typeof node === "string") {
      visitString(node, jsonPath);
    } else if (Array.isArray(node)) {
      // Todas as posições do array compartilham o mesmo caminho lógico [*] —
      // a granularidade real (uma linha por item) é resolvida pelo Grupo (§19).
      for (const item of node) walk(item, `${jsonPath}[*]`);
    } else if (node !== null && typeof node === "object") {
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        walk(value, `${jsonPath}.${key}`);
      }
    }
  }

  walk(json, "$");

  const occurrenceCountByTag = new Map<string, number>();
  for (const occurrence of occurrences) {
    occurrenceCountByTag.set(occurrence.tag, (occurrenceCountByTag.get(occurrence.tag) ?? 0) + 1);
  }

  const tags: DetectedTag[] = firstSeenOrder.map((tag, index) => ({
    tag,
    occurrenceCount: occurrenceCountByTag.get(tag) ?? 0,
    firstJsonPath: firstJsonPathByTag.get(tag) as string,
    templateOrder: index
  }));

  return { tags, occurrences };
}

export type SubstitutionValue = string | number | boolean | null;

/**
 * Aplica os valores resolvidos das Tags de volta no template (correio.md §7).
 * Quando o valor da propriedade é exatamente a Tag, o tipo original do valor
 * resolvido é preservado (número continua número). Quando a Tag está embutida
 * em um texto maior, é feita substituição textual (stringificando o valor).
 * Função pura — não executa nada do template, apenas troca strings/valores.
 */
export function substituteTags(json: unknown, valuesByTag: Map<string, SubstitutionValue>): unknown {
  function resolveText(text: string): unknown {
    const matches = text.match(TAG_REGEX);
    if (!matches) return text;

    // Valor composto somente pela Tag: preserva o tipo (número/boolean/null).
    if (matches.length === 1 && matches[0] === text) {
      const tag = matches[0];
      return valuesByTag.has(tag) ? valuesByTag.get(tag) ?? null : text;
    }

    // Tag dentro de um texto: substituição textual.
    return text.replace(TAG_REGEX, (tag) => {
      if (!valuesByTag.has(tag)) return tag;
      const value = valuesByTag.get(tag);
      return value === null || value === undefined ? "" : String(value);
    });
  }

  function walk(node: unknown): unknown {
    if (typeof node === "string") {
      return resolveText(node);
    }
    if (Array.isArray(node)) {
      return node.map((item) => walk(item));
    }
    if (node !== null && typeof node === "object") {
      const result: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        result[key] = walk(value);
      }
      return result;
    }
    return node;
  }

  return walk(json);
}

function findTagsIn(node: unknown, found: Set<string>): void {
  if (typeof node === "string") {
    const matches = node.match(TAG_REGEX);
    if (matches) for (const tag of matches) found.add(tag);
  } else if (Array.isArray(node)) {
    for (const item of node) findTagsIn(item, found);
  } else if (node !== null && typeof node === "object") {
    for (const value of Object.values(node as Record<string, unknown>)) findTagsIn(value, found);
  }
}

/**
 * Igual a {@link substituteTags}, mas também expande arrays repetíveis
 * (correio.md §19-20): um array cujos itens usam Tags de um Grupo com dados
 * de várias linhas do Qlik é substituído por um item por linha, usando o
 * primeiro item do array como modelo. Arrays sem Tags de nenhum Grupo
 * conhecido são substituídos normalmente (sem repetição).
 *
 * @param json Template original (ou uma versão canônica), nunca modificado.
 * @param scalarValuesByTag Valores de Tags fora de qualquer Grupo (ex.: `application`).
 * @param groupRows Para cada Grupo, uma linha do Qlik por posição do array,
 *   cada linha sendo um mapa tag→valor daquela linha.
 * @param tagToGroup Nome do Grupo de cada Tag que pertence a um Grupo.
 */
export function substituteTagsGrouped(
  json: unknown,
  scalarValuesByTag: Map<string, SubstitutionValue>,
  groupRows: Map<string, Array<Map<string, SubstitutionValue>>>,
  tagToGroup: Map<string, string>
): unknown {
  function resolveText(text: string, valuesByTag: Map<string, SubstitutionValue>): unknown {
    const matches = text.match(TAG_REGEX);
    if (!matches) return text;

    if (matches.length === 1 && matches[0] === text) {
      const tag = matches[0];
      return valuesByTag.has(tag) ? valuesByTag.get(tag) ?? null : text;
    }

    return text.replace(TAG_REGEX, (tag) => {
      if (!valuesByTag.has(tag)) return tag;
      const value = valuesByTag.get(tag);
      return value === null || value === undefined ? "" : String(value);
    });
  }

  function walk(node: unknown, valuesByTag: Map<string, SubstitutionValue>): unknown {
    if (typeof node === "string") {
      return resolveText(node, valuesByTag);
    }
    if (Array.isArray(node)) {
      const tagsInArray = new Set<string>();
      findTagsIn(node, tagsInArray);

      let groupName: string | undefined;
      for (const tag of tagsInArray) {
        const candidate = tagToGroup.get(tag);
        if (candidate && groupRows.has(candidate)) {
          groupName = candidate;
          break;
        }
      }

      if (groupName && node.length > 0) {
        const rows = groupRows.get(groupName) ?? [];
        const rowTemplate = node[0];
        return rows.map((rowValues) => {
          const merged = new Map(valuesByTag);
          for (const [tag, value] of rowValues) merged.set(tag, value);
          return walk(rowTemplate, merged);
        });
      }

      return node.map((item) => walk(item, valuesByTag));
    }
    if (node !== null && typeof node === "object") {
      const result: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        result[key] = walk(value, valuesByTag);
      }
      return result;
    }
    return node;
  }

  return walk(json, scalarValuesByTag);
}
