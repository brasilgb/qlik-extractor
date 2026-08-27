import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { statusBadgeClass, tagStatusTone } from "@/lib/status";
import { PageHeader } from "@/components/PageHeader";
import { EditTagModal } from "./EditTagModal";
import { getReport, listReportTags, validateReportTags, type ReportDetail, type ReportTag } from "./api";

const SOURCE_TYPE_LABELS: Record<string, string> = {
  application: "Aplicação",
  field: "Campo",
  dimension: "Dimensão",
  measure: "Medida",
  expression: "Expressão"
};

const STATUS_LABELS: Record<ReportTag["status"], string> = {
  pending: "Pendente",
  configured: "Configurada",
  invalid: "Inválida",
  stale: "Desatualizada"
};

function originLabel(tag: ReportTag): string {
  if (tag.source_type === "field") return tag.source_label ?? tag.source_id ?? "—";
  if (tag.source_type === "dimension" || tag.source_type === "measure") return tag.source_label ?? tag.source_library_id ?? "—";
  if (tag.source_type === "expression") return tag.source_expression ?? "—";
  if (tag.source_type === "application") return tag.source_label ?? tag.source_id ?? "—";
  return "—";
}

export function TagsPage() {
  const { id } = useParams<{ id: string }>();
  const reportId = Number(id);

  const [report, setReport] = useState<ReportDetail | null>(null);
  const [tags, setTags] = useState<ReportTag[]>([]);
  const [allowExpressionTags, setAllowExpressionTags] = useState(false);
  const [editingTag, setEditingTag] = useState<ReportTag | null>(null);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    const [reportData, tagsData] = await Promise.all([getReport(reportId), listReportTags(reportId)]);
    setReport(reportData);
    setTags(tagsData.tags);
    setAllowExpressionTags(tagsData.allowExpressionTags);
  }

  useEffect(() => {
    if (!Number.isFinite(reportId)) return;
    refresh().catch((error) => toast.error(error instanceof Error ? error.message : "Falha ao carregar Tags."));
  }, [reportId]);

  // Grupo da Tag configurada mais recentemente — sugerido como padrão ao
  // editar a próxima Tag ainda sem grupo (várias Tags seguidas costumam
  // pertencer ao mesmo grupo).
  const suggestedGroupName = useMemo(() => {
    const withGroup = tags.filter((t) => t.group_name);
    if (withGroup.length === 0) return undefined;
    withGroup.sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
    return withGroup[0].group_name ?? undefined;
  }, [tags]);

  async function handleValidate() {
    setBusy(true);
    try {
      const result = await validateReportTags(reportId);
      setTags(result.tags);
      toast.success(result.note);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao validar Tags.");
    } finally {
      setBusy(false);
    }
  }

  if (!report) {
    return <p className="text-sm text-muted-foreground">Carregando...</p>;
  }

  return (
    <div>
      <PageHeader title="Tags do Report" subtitle={report.name} />

      <Card>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Tag</TableHead>
                <TableHead>Tipo da origem</TableHead>
                <TableHead>Origem</TableHead>
                <TableHead>Grupo</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Ação</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tags.map((tag) => (
                <TableRow key={tag.id} className={cn(tag.status === "pending" && "bg-amber-50 dark:bg-amber-500/5")}>
                  <TableCell className="font-mono text-xs">{tag.tag}</TableCell>
                  <TableCell>{tag.source_type ? SOURCE_TYPE_LABELS[tag.source_type] : "—"}</TableCell>
                  <TableCell className="max-w-xs truncate">{originLabel(tag)}</TableCell>
                  <TableCell>{tag.group_name ?? "—"}</TableCell>
                  <TableCell>
                    <Badge className={statusBadgeClass(tagStatusTone[tag.status] ?? "neutral")}>{STATUS_LABELS[tag.status]}</Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="sm" onClick={() => setEditingTag(tag)}>
                      Editar
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {tags.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma Tag detectada no template.</p> : null}
        </CardContent>
      </Card>

      <div className="mt-6 flex items-center gap-2">
        <Button onClick={handleValidate} disabled={busy}>
          Salvar
        </Button>
        <Button variant="outline" asChild>
          <Link to={`/reports/${reportId}`}>Voltar</Link>
        </Button>
      </div>

      {editingTag ? (
        <EditTagModal
          reportId={reportId}
          appId={report.app_id}
          tag={editingTag}
          allowExpressionTags={allowExpressionTags}
          suggestedGroupName={suggestedGroupName}
          onClose={() => setEditingTag(null)}
          onSaved={(updated) => setTags((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))}
        />
      ) : null}
    </div>
  );
}
