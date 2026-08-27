import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { resolveComputedValue, resolveJobParameters } from "../src/jobParameters.js";
import type { JobParameter } from "../src/database.js";

const NOW = DateTime.fromISO("2026-08-18T10:00:00", { zone: "America/Sao_Paulo" });

function param(overrides: Partial<JobParameter>): JobParameter {
  return {
    id: 1,
    job_id: 1,
    field_name: "Data",
    value_mode: "fixed",
    fixed_value: null,
    computed_kind: null,
    sort_order: 0,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides
  };
}

describe("resolveComputedValue", () => {
  it("current_date", () => expect(resolveComputedValue("current_date", NOW)).toBe("2026-08-18"));
  it("previous_day", () => expect(resolveComputedValue("previous_day", NOW)).toBe("2026-08-17"));
  it("first_day_of_month", () => expect(resolveComputedValue("first_day_of_month", NOW)).toBe("2026-08-01"));
  it("last_day_of_month", () => expect(resolveComputedValue("last_day_of_month", NOW)).toBe("2026-08-31"));
  it("previous_month", () => expect(resolveComputedValue("previous_month", NOW)).toBe("2026-07-01"));
});

describe("resolveJobParameters", () => {
  it("parâmetro fixo vira uma seleção com o valor configurado", () => {
    const result = resolveJobParameters([param({ field_name: "Filial", value_mode: "fixed", fixed_value: "Lajeado" })]);
    expect(result).toEqual([{ field: "Filial", values: ["Lajeado"] }]);
  });

  it("parâmetro computado usa o valor calculado na hora da execução", () => {
    const result = resolveJobParameters(
      [param({ field_name: "Data", value_mode: "computed", computed_kind: "current_date" })],
      {},
      NOW
    );
    expect(result).toEqual([{ field: "Data", values: ["2026-08-18"] }]);
  });

  it("parâmetro manual sem override vira seleção vazia", () => {
    const result = resolveJobParameters([param({ field_name: "Filial", value_mode: "manual" })]);
    expect(result).toEqual([{ field: "Filial", values: [] }]);
  });

  it("parâmetro manual com override usa o valor informado na execução", () => {
    const result = resolveJobParameters(
      [param({ field_name: "Filial", value_mode: "manual" })],
      { Filial: "Estrela" }
    );
    expect(result).toEqual([{ field: "Filial", values: ["Estrela"] }]);
  });

  it("respeita sort_order mesmo que os parâmetros cheguem fora de ordem", () => {
    const result = resolveJobParameters([
      param({ id: 2, field_name: "B", sort_order: 1, fixed_value: "b" }),
      param({ id: 1, field_name: "A", sort_order: 0, fixed_value: "a" })
    ]);
    expect(result.map((r) => r.field)).toEqual(["A", "B"]);
  });
});
