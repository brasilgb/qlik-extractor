import { Briefcase, CalendarClock, FileText, ListChecks, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { executionStatusTone, statusBadgeClass } from "@/lib/status";
import { PageHeader } from "@/components/PageHeader";
import {
  getStatus,
  listJobExecutions,
  listJobs,
  listReports,
  listTasks,
  type JobExecutionListRow,
  type JobListItem,
  type Report,
  type Task
} from "./api";

const executionStatusLabels: Record<string, string> = {
  pending: "Aguardando",
  queued: "Na fila",
  running: "Em execução",
  success: "Sucesso",
  partial_success: "Parcial",
  failed: "Falhou",
  cancelled: "Cancelada",
  timeout: "Timeout",
  skipped: "Pulada"
};

export function DashboardPage() {
  const navigate = useNavigate();
  const [reports, setReports] = useState<Report[]>([]);
  const [jobs, setJobs] = useState<JobListItem[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [recentExecutions, setRecentExecutions] = useState<JobExecutionListRow[]>([]);
  // null = ainda não checou; true/false = resultado do último /api/status
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);

  async function refresh() {
    // A checagem da API é isolada do resto: um relatório/job com erro não
    // pode fazer a luz de status parecer que a API caiu.
    try {
      await getStatus();
      setApiOnline(true);
    } catch {
      setApiOnline(false);
    }

    const [reportsResponse, jobsResponse, tasksResponse, executionsResponse] = await Promise.all([
      listReports(),
      listJobs(),
      listTasks(),
      listJobExecutions({ pageSize: 5 })
    ]);
    setReports(reportsResponse ?? []);
    setJobs(jobsResponse ?? []);
    setTasks(tasksResponse ?? []);
    setRecentExecutions(executionsResponse.rows);
  }

  useEffect(() => {
    refresh().catch((error) => {
      toast.error(error instanceof Error ? error.message : "Falha ao carregar status.");
    });
  }, []);

  const validReports = reports.filter((r) => r.status === "valid" || r.status === "published").length;
  const activeJobs = jobs.filter((j) => j.status === "active").length;
  const activeTasks = tasks.filter((t) => t.status === "active").length;
  const upcomingTasks = tasks
    .filter((t) => t.status === "active" && t.next_run_at)
    .sort((a, b) => new Date(a.next_run_at as string).getTime() - new Date(b.next_run_at as string).getTime());
  const nextRun = upcomingTasks[0];

  return (
    <div>
      <PageHeader
        title="Início"
        actions={
          <>
            {apiOnline === false ? (
              <Badge className={cn(statusBadgeClass("danger"), "gap-1.5")}>
                <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
                API indisponível —{" "}
                <Link to="/settings" className="underline underline-offset-2">
                  verifique a conexão
                </Link>
              </Badge>
            ) : (
              <Badge className={cn(statusBadgeClass("success"), "gap-1.5")}>
                <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
                {apiOnline === null ? "Verificando API..." : "API ativa"}
              </Badge>
            )}
            <Button variant="outline" size="icon" aria-label="Atualizar" onClick={refresh}>
              <RefreshCw className="size-4" />
            </Button>
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Link to="/reports">
          <Card className="transition-colors hover:border-primary/50">
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">Reports válidos</CardTitle>
              <FileText className="size-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-semibold">
                {validReports} / {reports.length}
              </div>
            </CardContent>
          </Card>
        </Link>
        <Link to="/jobs">
          <Card className="transition-colors hover:border-primary/50">
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">Jobs ativos</CardTitle>
              <Briefcase className="size-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-semibold">
                {activeJobs} / {jobs.length}
              </div>
            </CardContent>
          </Card>
        </Link>
        <Link to="/tasks">
          <Card className="transition-colors hover:border-primary/50">
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">Tasks ativas</CardTitle>
              <ListChecks className="size-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-semibold">
                {activeTasks} / {tasks.length}
              </div>
            </CardContent>
          </Card>
        </Link>
        <Link to="/tasks">
          <Card className="transition-colors hover:border-primary/50">
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">Próxima execução agendada</CardTitle>
              <CalendarClock className="size-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-semibold">
                {nextRun ? new Date(nextRun.next_run_at as string).toLocaleString("pt-BR") : "Nenhuma"}
              </div>
            </CardContent>
          </Card>
        </Link>
      </div>

      {recentExecutions.length > 0 ? (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Últimas execuções de Job</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Quando</TableHead>
                  <TableHead>Aplicação</TableHead>
                  <TableHead>Job</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Resultado</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recentExecutions.map((exec) => (
                  <TableRow
                    key={exec.id}
                    className="cursor-pointer"
                    tabIndex={0}
                    onClick={() => navigate(`/history?jobId=${exec.job_id}`)}
                    onKeyDown={(e) => e.key === "Enter" && navigate(`/history?jobId=${exec.job_id}`)}
                  >
                    <TableCell>{exec.created_at ? new Date(exec.created_at).toLocaleString("pt-BR") : "—"}</TableCell>
                    <TableCell>{exec.app_name ?? "—"}</TableCell>
                    <TableCell>{exec.job_name}</TableCell>
                    <TableCell>
                      <Badge className={statusBadgeClass(executionStatusTone[exec.status] ?? "neutral")}>
                        {executionStatusLabels[exec.status] ?? exec.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="max-w-md truncate">{exec.error_message ?? exec.result_summary ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
