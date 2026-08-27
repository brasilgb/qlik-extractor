import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";

describe("App", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/status")) {
          return Response.json({
            ok: true,
            appId: "solar-app-id",
            outputDir: "/app/output"
          });
        }

        if (url.endsWith("/reports") || url.endsWith("/jobs") || url.endsWith("/tasks") || url.includes("/job-executions")) {
          return Response.json({ ok: true, data: [] });
        }

        return Response.json({ ok: true, appId: "solar-app-id", engineVersion: "12.936.0" });
      })
    );
  });

  it("carrega o Início mostrando a API ativa, sem a extração de catálogo legada", async () => {
    render(<App />);

    await screen.findByText("API ativa");
    expect(screen.queryByRole("button", { name: /extrair catálogo/i })).not.toBeInTheDocument();
    expect(screen.getByText("Reports válidos")).toBeVisible();
  });

  it("mostra a API indisponível com link para configurar a conexão quando /status falha", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/status")) {
          return new Response("erro", { status: 500 });
        }
        return Response.json({ ok: true, data: [] });
      })
    );

    render(<App />);

    const link = await screen.findByRole("link", { name: /verifique a conexão/i });
    expect(link).toHaveAttribute("href", "/settings");
  });
});
