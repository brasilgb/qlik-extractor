import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { executionStatusTone, statusBadgeClass } from "@/lib/status";
import { PageHeader } from "@/components/PageHeader";
import { Modal } from "./Modal";
import {
  getJobExecution,
  listJobExecutions,
  listTaskExecutions,
  type JobExecutionDetail,
  type JobExecutionListRow,
  type TaskExecution
} from "./api";

const executionStatusLabels: Record<string, string> = {
  pending: "Aguardando",
  queued: "Na fila",
  running: "Em execução",
  success: "Sucesso",
  partial_success: "Parcialmente concluída",
  failed: "Falhou",
  cancelled: "Cancelada",
  timeout: "Tempo excedido",
  skipped: "Pulada"
};

const PAGE_SIZE = 25;

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleString("pt-BR") : "—";
}

export function ExecutionHistoryPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const jobId = searchParams.get("jobId");
  const taskId = searchParams.get("taskId");
  const statusFilter = searchParams.get("status") ?? "";
  const page = Number(searchParams.get("page") ?? "1") || 1;

  const [jobExecutions, setJobExecutions] = useState<JobExecutionListRow[]>([]);
  const [total, setTotal] = useState(0);
  const [taskExecutions, setTaskExecutions] = useState<TaskExecution[]>([]);
  const [selected, setSelected] = useState<JobExecutionDetail | null>(null);

  async function refresh() {
    const result = await listJobExecutions({
      jobId: jobId ? Number(jobId) : undefined,
      taskId: taskId ? Number(taskId) : undefined,
      status: statusFilter || undefined,
      page,
      pageSize: PAGE_SIZE
    });
    setJobExecutions(result.rows);
    setTotal(result.total);
    if (taskId) {
      setTaskExecutions(await listTaskExecutions(Number(taskId)));
    } else {
      setTaskExecutions([]);
    }
  }

  useEffect(() => {
    refresh().catch((error) => toast.error(error instanceof Error ? error.message : "Falha ao carregar o histórico."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId, taskId, statusFilter, page]);

  function updateParam(key: string, value: string | null) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    // Qualquer mudança de filtro reinicia a paginação.
    if (key !== "page") next.delete("page");
    setSearchParams(next);
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  async function openDetail(id: number) {
    try {
      setSelected(await getJobExecution(id));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao carregar a execução.");
    }
  }

  return (
    <div>
      <PageHeader title="Histórico de execuções" subtitle="Consulte execuções de Jobs e Tasks, com contadores, arquivo gerado e logs por etapa." />

      <div className="grid gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Filtros</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3">
            <div className="grid max-w-xs gap-2">
              <Label htmlFor="status-filter">Status</Label>
              <Select value={statusFilter || "__all__"} onValueChange={(value) => updateParam("status", value !== "__all__" ? value : null)}>
                <SelectTrigger id="status-filter" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">Todos</SelectItem>
                  {Object.entries(executionStatusLabels).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {jobId ? <p className="text-xs text-muted-foreground">Filtrando pelo Job #{jobId}.</p> : null}
            {taskId ? <p className="text-xs text-muted-foreground">Filtrando pela Task #{taskId}.</p> : null}
          </CardContent>
        </Card>

        {taskId && taskExecutions.length > 0 ? (
          <Card>
            <CardHeader>
              <CardTitle>Execuções da Task</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Quando</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Resumo</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {taskExecutions.map((exec) => (
                    <TableRow key={exec.id}>
                      <TableCell>{formatDate(exec.started_at)}</TableCell>
                      <TableCell>
                        <Badge className={statusBadgeClass(executionStatusTone[exec.status] ?? "neutral")}>
                          {executionStatusLabels[exec.status] ?? exec.status}
                        </Badge>
                      </TableCell>
                      <TableCell>{exec.message ?? `${exec.completed_jobs}/${exec.total_jobs} concluído(s)`}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle>Execuções de Job</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Quando</TableHead>
                  <TableHead>Aplicação</TableHead>
                  <TableHead>Job</TableHead>
                  <TableHead>Origem</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Linhas</TableHead>
                  <TableHead>Resultado</TableHead>
                  <TableHead className="text-right">Ação</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {jobExecutions.map((exec) => (
                  <TableRow key={exec.id}>
                    <TableCell>{formatDate(exec.created_at)}</TableCell>
                    <TableCell>{exec.app_name ?? "—"}</TableCell>
                    <TableCell>{exec.job_name}</TableCell>
                    <TableCell>{exec.trigger_type === "manual" ? "Manual" : "Agendada"}</TableCell>
                    <TableCell>
                      <Badge className={statusBadgeClass(executionStatusTone[exec.status] ?? "neutral")}>
                        {executionStatusLabels[exec.status] ?? exec.status}
                      </Badge>
                    </TableCell>
                    <TableCell>{exec.rows_read ?? "—"}</TableCell>
                    <TableCell className="max-w-xs truncate">{exec.error_message ?? exec.result_summary ?? "—"}</TableCell>
                    <TableCell className="text-right">
                      <Button variant="ghost" size="sm" onClick={() => openDetail(exec.id)}>
                        Detalhes
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {jobExecutions.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma execução encontrada.</p> : null}

            {total > 0 ? (
              <div className="flex items-center justify-between pt-2">
                <p className="text-xs text-muted-foreground">
                  Página {page} de {totalPages} — {total} execuç{total === 1 ? "ão" : "ões"}.
                </p>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page <= 1}
                    onClick={() => updateParam("page", String(page - 1))}
                  >
                    Anterior
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page >= totalPages}
                    onClick={() => updateParam("page", String(page + 1))}
                  >
                    Próxima
                  </Button>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>

      </div>

      {selected ? (
        <Modal title={`Execução #${selected.id}`} onClose={() => setSelected(null)} className="sm:max-w-3xl">
          <div className="grid gap-6">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">Status</dt>
              <dd>
                <Badge className={statusBadgeClass(executionStatusTone[selected.status] ?? "neutral")}>
                  {executionStatusLabels[selected.status] ?? selected.status}
                </Badge>
              </dd>
              <dt className="text-muted-foreground">Início</dt>
              <dd>{formatDate(selected.started_at)}</dd>
              <dt className="text-muted-foreground">Término</dt>
              <dd>{formatDate(selected.finished_at)}</dd>
              <dt className="text-muted-foreground">Linhas lidas / transformadas / gravadas / rejeitadas</dt>
              <dd>
                {selected.rows_read ?? "—"} / {selected.rows_transformed ?? "—"} / {selected.rows_written ?? "—"} /{" "}
                {selected.rows_rejected ?? "—"}
              </dd>
              <dt className="text-muted-foreground">Arquivo gerado</dt>
              <dd className="break-all font-mono text-xs">{selected.output_file ?? "—"}</dd>
              <dt className="text-muted-foreground">Destino PostgreSQL</dt>
              <dd className="break-all font-mono text-xs">{selected.pg_destination ?? "—"}</dd>
              <dt className="text-muted-foreground">Tentativa</dt>
              <dd>{selected.attempt_number}</dd>
              {selected.error_message ? (
                <>
                  <dt className="text-muted-foreground">Erro</dt>
                  <dd className="text-destructive">{selected.error_message}</dd>
                </>
              ) : null}
              {selected.parameters_resolved ? (
                <>
                  <dt className="text-muted-foreground">Parâmetros resolvidos</dt>
                  <dd>
                    <pre className="max-h-64 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs">
                      {JSON.stringify(selected.parameters_resolved, null, 2)}
                    </pre>
                  </dd>
                </>
              ) : null}
            </dl>

            <div>
              <h3 className="mb-2 text-sm font-semibold">Logs</h3>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Quando</TableHead>
                    <TableHead>Etapa</TableHead>
                    <TableHead>Mensagem</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {selected.logs.map((log) => (
                    <TableRow key={log.id} className={cn(log.level === "error" && "bg-red-50 dark:bg-red-500/5")}>
                      <TableCell>{formatDate(log.created_at)}</TableCell>
                      <TableCell>{log.step}</TableCell>
                      <TableCell>{log.message}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {selected.logs.length === 0 ? <p className="py-4 text-center text-sm text-muted-foreground">Nenhum log registrado.</p> : null}
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
