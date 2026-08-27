import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { TagsPage } from "./TagsPage";

const REPORT = {
  id: 1,
  name: "Resumo de faturamento das filiais",
  slug: "resumo-filiais",
  description: null,
  connection_id: 1,
  app_id: 1,
  active_template_version_id: 2,
  status: "mapping",
  default_page_size: null,
  retain_raw_json: false,
  created_by: null,
  created_at: "2026-08-15T00:00:00.000Z",
  updated_at: "2026-08-15T00:00:00.000Z",
  published_at: null,
  activeTemplateVersion: {
    id: 2,
    report_id: 1,
    version: 1,
    template_name: "Resumo",
    original_file_name: "template-resumo-filiais.json",
    original_json: {},
    canonical_json: null,
    schema_version: 1,
    validation_errors: null,
    is_legacy: false,
    sha256: "abc",
    created_at: "2026-08-15T00:00:00.000Z"
  }
};

function tagRow(overrides: Partial<Record<string, unknown>>) {
  return {
    id: 10,
    template_version_id: 2,
    tag: "#nomeFilial",
    occurrence_count: 1,
    first_json_path: "$.filiais[*].nome",
    template_order: 0,
    source_type: null,
    source_id: null,
    source_label: null,
    source_library_id: null,
    source_expression: null,
    source_format: null,
    sort_order: null,
    group_name: null,
    status: "pending",
    updated_by: null,
    created_at: "2026-08-15T00:00:00.000Z",
    updated_at: "2026-08-15T00:00:00.000Z",
    ...overrides
  };
}

function renderTagsPage() {
  return render(
    <MemoryRouter initialEntries={["/reports/1/tags"]}>
      <Routes>
        <Route path="/reports/:id/tags" element={<TagsPage />} />
      </Routes>
    </MemoryRouter>
  );
}

describe("TagsPage", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/reports/1") && (!init || init.method === undefined)) {
          return Response.json({ ok: true, data: REPORT });
        }
        if (url.endsWith("/reports/1/tags") && (!init || init.method === undefined)) {
          return Response.json({
            ok: true,
            reportId: 1,
            templateVersionId: 2,
            allowExpressionTags: false,
            tags: [tagRow({ id: 10, tag: "#nomeFilial" }), tagRow({ id: 11, tag: "#valorFaturamento", template_order: 1 })]
          });
        }
        if (url.endsWith("/apps/1/catalog/fields")) {
          return Response.json({ ok: true, data: [{ id: "Descrição Tabelas Filial", name: "Descrição Tabelas Filial" }] });
        }
        if (url.match(/\/reports\/1\/tags\/10$/) && init?.method === "PUT") {
          return Response.json({
            ok: true,
            data: tagRow({ id: 10, tag: "#nomeFilial", source_type: "field", source_id: "Descrição Tabelas Filial", source_label: "Descrição Tabelas Filial", status: "configured" })
          });
        }
        return Response.json({ ok: false, error: `unhandled ${url}` }, { status: 404 });
      })
    );
  });

  it("lista as Tags detectadas com status pendente", async () => {
    renderTagsPage();

    await screen.findByText("#nomeFilial");
    expect(screen.getByText("#valorFaturamento")).toBeVisible();
    expect(screen.getAllByText("Pendente")).toHaveLength(2);
  });

  it("abre o modal Editar, liga a Tag a um Campo real e atualiza a linha da tabela", async () => {
    renderTagsPage();
    await screen.findByText("#nomeFilial");

    const editButtons = screen.getAllByRole("button", { name: "Editar" });
    await userEvent.click(editButtons[0]);

    const dialog = await screen.findByRole("dialog", { name: /editar tag #nomefilial/i });
    await userEvent.selectOptions(within(dialog).getByLabelText("Tipo da origem"), "field");

    await screen.findByText("Descrição Tabelas Filial", { selector: ".searchable-select-list button" });
    await userEvent.click(screen.getByRole("button", { name: "Descrição Tabelas Filial" }));
    // Tag dentro de um array ("[*]" no first_json_path) exige Grupo.
    await userEvent.type(within(dialog).getByLabelText(/grupo/i), "FILIAIS");
    await userEvent.click(within(dialog).getByRole("button", { name: "Confirmar" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getAllByText("Configurada").length).toBeGreaterThan(0));
  });

  it("bloqueia Confirmar sem Grupo quando a Tag está dentro de um array", async () => {
    renderTagsPage();
    await screen.findByText("#nomeFilial");

    const editButtons = screen.getAllByRole("button", { name: "Editar" });
    await userEvent.click(editButtons[0]);

    const dialog = await screen.findByRole("dialog", { name: /editar tag #nomefilial/i });
    await userEvent.selectOptions(within(dialog).getByLabelText("Tipo da origem"), "field");
    await screen.findByText("Descrição Tabelas Filial", { selector: ".searchable-select-list button" });
    await userEvent.click(screen.getByRole("button", { name: "Descrição Tabelas Filial" }));

    await userEvent.click(within(dialog).getByRole("button", { name: "Confirmar" }));

    // Sem Grupo preenchido, o modal continua aberto (a validação bloqueou o Confirmar).
    expect(screen.getByRole("dialog", { name: /editar tag #nomefilial/i })).toBeInTheDocument();
  });
});
