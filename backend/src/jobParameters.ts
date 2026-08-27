/**
 * Parâmetros de um Job (correio.md módulo 2, "Parâmetros") — cada linha de
 * `job_parameters` vira, na execução, uma seleção de campo aplicada no Qlik
 * (`qlik.ts#applyFieldSelections`) antes de rodar os hipercubos do Report.
 *
 * Valores computados usam luxon com fuso horário fixo `America/Sao_Paulo`
 * (correio.md §3: "O fuso horário padrão deverá ser America/Sao_Paulo") —
 * DST-safe mesmo que o servidor rode em UTC.
 */
import { DateTime } from "luxon";
import type { JobParameter, JobParameterComputedKind } from "./database.js";

const DEFAULT_ZONE = "America/Sao_Paulo";
const ISO_DATE = "yyyy-LL-dd";

/** Data/hora "agora" no fuso do Job — isolado para poder ser injetado em testes. */
export function jobNow(zone = DEFAULT_ZONE): DateTime {
  return DateTime.now().setZone(zone);
}

/**
 * Resolve um `computed_kind` para o valor de texto que será usado na
 * seleção de campo. O formato é sempre ISO (`yyyy-LL-dd`) — não há conversão
 * automática para o formato de exibição do campo Qlik; é responsabilidade do
 * operador escolher um campo compatível (mesmo espírito do correio.md §16:
 * "Não inventar a escala").
 */
export function resolveComputedValue(kind: JobParameterComputedKind, now: DateTime): string {
  switch (kind) {
    case "current_date":
      return now.toFormat(ISO_DATE);
    case "previous_day":
      return now.minus({ days: 1 }).toFormat(ISO_DATE);
    case "first_day_of_month":
      return now.startOf("month").toFormat(ISO_DATE);
    case "last_day_of_month":
      return now.endOf("month").toFormat(ISO_DATE);
    case "previous_month":
      return now.minus({ months: 1 }).startOf("month").toFormat(ISO_DATE);
    default: {
      const _exhaustive: never = kind;
      throw new Error(`Tipo de valor computado desconhecido: ${_exhaustive}`);
    }
  }
}

export interface FieldSelection {
  field: string;
  values: string[];
}

/**
 * Resolve todos os parâmetros de um Job em seleções de campo prontas para
 * `applyFieldSelections`. `manualOverrides` (chave = field_name) substitui o
 * valor de parâmetros com `value_mode: 'manual'` — usado quando o operador
 * informa o valor na hora de clicar em "Executar agora"; parâmetros manuais
 * sem override viram uma seleção vazia (nenhum valor selecionado).
 */
export function resolveJobParameters(
  parameters: JobParameter[],
  manualOverrides: Record<string, string | string[]> = {},
  now: DateTime = jobNow()
): FieldSelection[] {
  return parameters
    .slice()
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((param): FieldSelection => {
      if (param.value_mode === "fixed") {
        return { field: param.field_name, values: param.fixed_value ? [param.fixed_value] : [] };
      }
      if (param.value_mode === "computed") {
        if (!param.computed_kind) return { field: param.field_name, values: [] };
        return { field: param.field_name, values: [resolveComputedValue(param.computed_kind, now)] };
      }
      // value_mode === "manual"
      const override = manualOverrides[param.field_name];
      if (override === undefined) return { field: param.field_name, values: [] };
      return { field: param.field_name, values: Array.isArray(override) ? override : [override] };
    });
}
