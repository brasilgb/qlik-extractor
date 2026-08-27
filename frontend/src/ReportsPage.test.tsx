import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { ReportsPage } from "./ReportsPage";

describe("ReportsPage", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/reports")) return Response.json({ ok: true, data: [] });
        if (url.endsWith("/connections")) return Response.json({ ok: true, data: [{ id: 1, name: "Servidor Qlik", host: "qlik.local" }] });
        return Response.json({ ok: false, error: `unhandled ${url}` }, { status: 404 });
      })
    );
  });

  it("marca reports com a checkbox e exclui os selecionados via DELETE", async () => {
    const reports = [
      { id: 1, name: "Faturamento", status: "valid" },
      { id: 2, name: "Estoque", status: "draft" }
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/reports") && (!init || init.method === undefined)) {
          return Response.json({ ok: true, data: reports });
        }
        if (url.endsWith("/reports/1") && init?.method === "DELETE") {
          reports.splice(0, 1);
          return Response.json({ ok: true, status: "deleted", message: "Report removido." });
        }
        return Response.json({ ok: false, error: `unhandled ${url}` }, { status: 404 });
      })
    );
    vi.spyOn(window, "confirm").mockReturnValue(true);

    render(
      <MemoryRouter>
        <ReportsPage />
      </MemoryRouter>
    );

    await screen.findByText("Faturamento");
    await userEvent.click(screen.getByRole("checkbox", { name: /selecionar faturamento/i }));

    const bulkDelete = screen.getByRole("button", { name: /excluir marcados \(1\)/i });
    await userEvent.click(bulkDelete);

    await waitFor(() => expect(screen.queryByText("Faturamento")).not.toBeInTheDocument());
    expect(screen.getByText("Estoque")).toBeVisible();
  });

  it("quando há Jobs vinculados, pergunta e exclui em cascata (report + jobs) só se confirmado", async () => {
    const reports = [{ id: 1, name: "Faturamento", status: "valid" }];
    const blockingJobs = [{ id: 10, name: "Job Faturamento Diário" }];
    const cascadeCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/reports") && (!init || init.method === undefined)) {
          return Response.json({ ok: true, data: reports });
        }
        if (url === "/api/reports/1" && init?.method === "DELETE") {
          return Response.json({ ok: true, status: "disabled", message: "Este Report tem Jobs vinculados...", blockingJobs });
        }
        if (url === "/api/reports/1?cascade=true" && init?.method === "DELETE") {
          cascadeCalls.push(url);
          reports.splice(0, 1);
          return Response.json({ ok: true, status: "deleted", message: "Report removido junto com 1 Job(s) vinculado(s)." });
        }
        return Response.json({ ok: false, error: `unhandled ${url}` }, { status: 404 });
      })
    );
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);

    render(
      <MemoryRouter>
        <ReportsPage />
      </MemoryRouter>
    );

    await screen.findByText("Faturamento");
    await userEvent.click(screen.getByRole("button", { name: /^excluir$/i }));

    await waitFor(() => expect(screen.queryByText("Faturamento")).not.toBeInTheDocument());
    expect(cascadeCalls).toEqual(["/api/reports/1?cascade=true"]);
    // Duas confirmações: excluir o report, e depois excluir em cascata.
    expect(confirmSpy).toHaveBeenCalledTimes(2);
    expect(confirmSpy.mock.calls[1][0]).toContain("Job Faturamento Diário");
  });

  it("não exibe o campo Output Format nem o botão Images (correio.md §2, §4)", async () => {
    render(
      <MemoryRouter>
        <ReportsPage />
      </MemoryRouter>
    );

    await userEvent.click(screen.getByRole("link", { name: /novo report/i }));

    expect(screen.queryByText(/output format/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /images/i })).not.toBeInTheDocument();
    // Antes do primeiro salvamento, mostra somente Salvar/Cancelar — nunca Tags.
    expect(screen.queryByRole("link", { name: /^tags$/i })).not.toBeInTheDocument();
  });
});
