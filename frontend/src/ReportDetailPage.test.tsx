import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ReportDetailPage } from "./ReportDetailPage";

const DRAFT_REPORT = {
  id: 1,
  name: "Resumo de faturamento das filiais",
  slug: "resumo-filiais",
  description: null,
  connection_id: 1,
  app_id: 1,
  active_template_version_id: null,
  status: "draft",
  default_page_size: null,
  retain_raw_json: false,
  created_by: null,
  created_at: "2026-08-15T00:00:00.000Z",
  updated_at: "2026-08-15T00:00:00.000Z",
  published_at: null,
  activeTemplateVersion: null
};

const MAPPED_REPORT = { ...DRAFT_REPORT, status: "mapping", active_template_version_id: 2 };

function renderDetail() {
  return render(
    <MemoryRouter initialEntries={["/reports/1"]}>
      <Routes>
        <Route path="/reports/:id" element={<ReportDetailPage />} />
      </Routes>
    </MemoryRouter>
  );
}

describe("ReportDetailPage", () => {
  it("não mostra o botão Tags antes do template ser salvo, e não exibe Output Format/Images", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (url.endsWith("/reports/1") ? Response.json({ ok: true, data: DRAFT_REPORT }) : Response.json({ ok: false }, { status: 404 })))
    );

    renderDetail();
    await screen.findByText("Resumo de faturamento das filiais");

    expect(screen.queryByRole("link", { name: /^tags$/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/output format/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /images/i })).not.toBeInTheDocument();
  });

  it("mostra o botão Tags depois que o Report tem uma versão de template ativa", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (url.endsWith("/reports/1") ? Response.json({ ok: true, data: MAPPED_REPORT }) : Response.json({ ok: false }, { status: 404 })))
    );

    renderDetail();
    await screen.findByText("Resumo de faturamento das filiais");

    expect(screen.getByRole("link", { name: /^tags$/i })).toBeVisible();
  });
});
