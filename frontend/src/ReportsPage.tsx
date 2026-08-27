import { FilePlus2, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/PageHeader";
import { reportStatusTone, statusBadgeClass } from "@/lib/status";
import { deleteReport, listReports, type Report } from "./api";

const statusLabels: Record<Report["status"], string> = {
  draft: "Rascunho",
  mapping: "Aguardando ligação",
  valid: "Válido",
  published: "Publicado",
  disabled: "Desativado"
};

export function ReportsPage() {
  const navigate = useNavigate();
  const [reports, setReports] = useState<Report[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [deleting, setDeleting] = useState(false);

  async function refresh() {
    const data = await listReports();
    setReports(data);
    // Descarta seleções de reports que não existem mais na lista atualizada.
    setSelectedIds((prev) => new Set([...prev].filter((id) => data.some((r) => r.id === id))));
  }

  useEffect(() => {
    refresh().catch((error) => toast.error(error instanceof Error ? error.message : "Falha ao carregar reports."));
  }, []);

  function toggleSelected(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleDeleteOne(report: Report) {
    if (!window.confirm(`Excluir o report "${report.name}"?`)) return;
    try {
      const result = await deleteReport(report.id);
      if (result.status === "disabled" && result.blockingJobs?.length) {
        // Bloqueado por Jobs vinculados — pergunta explicitamente se quer
        // excluir tudo em cascata, listando o que será perdido.
        const jobNames = result.blockingJobs.map((j) => j.name).join(", ");
        const confirmCascade = window.confirm(
          `"${report.name}" tem ${result.blockingJobs.length} Job(s) vinculado(s): ${jobNames}.\n\n` +
            "Excluir o report junto com esses Jobs e todo o histórico de execuções deles? Essa ação não pode ser desfeita."
        );
        if (confirmCascade) {
          const cascadeResult = await deleteReport(report.id, { cascade: true });
          toast.success(cascadeResult.message);
        } else {
          toast.info(result.message);
        }
      } else {
        toast.success(result.message);
      }
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao excluir o report.");
    }
  }

  async function handleDeleteSelected() {
    if (selectedIds.size === 0) return;
    if (!window.confirm(`Excluir os ${selectedIds.size} report(s) marcados?`)) return;
    setDeleting(true);
    const ids = [...selectedIds];
    const idToName = new Map(reports.map((r) => [r.id, r.name]));

    const firstPass = await Promise.allSettled(ids.map((id) => deleteReport(id)));
    const blocked = ids
      .map((id, index) => ({ id, result: firstPass[index] }))
      .filter(
        (
          entry
        ): entry is { id: number; result: PromiseFulfilledResult<Awaited<ReturnType<typeof deleteReport>>> } =>
          entry.result.status === "fulfilled" && entry.result.value.status === "disabled" && !!entry.result.value.blockingJobs?.length
      );
    const failures = firstPass.filter((r) => r.status === "rejected").length;

    let cascadeCount = 0;
    if (blocked.length > 0) {
      const summary = blocked
        .map((b) => `${idToName.get(b.id) ?? `#${b.id}`} (${b.result.value.blockingJobs!.map((j) => j.name).join(", ")})`)
        .join("\n");
      const confirmCascade = window.confirm(
        `${blocked.length} report(s) têm Jobs vinculados e não foram excluídos:\n${summary}\n\n` +
          "Excluir esses reports junto com os Jobs e o histórico de execuções deles? Essa ação não pode ser desfeita."
      );
      if (confirmCascade) {
        const cascadeResults = await Promise.allSettled(blocked.map((b) => deleteReport(b.id, { cascade: true })));
        cascadeCount = cascadeResults.filter((r) => r.status === "fulfilled").length;
      }
    }

    const deletedOutright = ids.length - blocked.length - failures;
    const stillDisabled = blocked.length - cascadeCount;
    const parts = [
      deletedOutright + cascadeCount > 0 ? `${deletedOutright + cascadeCount} excluído(s)` : null,
      stillDisabled > 0 ? `${stillDisabled} desativado(s) (não excluído)` : null,
      failures > 0 ? `${failures} falharam` : null
    ].filter(Boolean);
    const summaryMessage = parts.join(", ") + ".";
    if (failures > 0) toast.error(summaryMessage);
    else toast.success(summaryMessage);
    setDeleting(false);
    await refresh();
  }

  return (
    <div>
      <PageHeader
        title="Relatórios"
        subtitle="Defina o que extrair do Qlik e para onde os dados devem ir."
        actions={
          <>
            {selectedIds.size > 0 && (
              <Button variant="destructive" onClick={handleDeleteSelected} disabled={deleting}>
                <Trash2 />
                {deleting ? "Excluindo..." : `Excluir marcados (${selectedIds.size})`}
              </Button>
            )}
            <Button asChild>
              <Link to="/reports/new">
                <FilePlus2 />
                Novo Report
              </Link>
            </Button>
          </>
        }
      />

      <Card>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10" />
                <TableHead>Nome</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Ação</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {reports.map((report) => (
                <TableRow key={report.id}>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      aria-label={`Selecionar ${report.name}`}
                      checked={selectedIds.has(report.id)}
                      onCheckedChange={() => toggleSelected(report.id)}
                    />
                  </TableCell>
                  <TableCell className="cursor-pointer font-medium" onClick={() => navigate(`/reports/${report.id}`)}>
                    {report.name}
                  </TableCell>
                  <TableCell>
                    <Badge className={statusBadgeClass(reportStatusTone[report.status] ?? "neutral")}>
                      {statusLabels[report.status]}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => handleDeleteOne(report)}>
                      <Trash2 />
                      Excluir
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {reports.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">Nenhum report cadastrado ainda.</p> : null}
        </CardContent>
      </Card>
    </div>
  );
}
