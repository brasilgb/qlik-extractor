import { Copy, History, MoreHorizontal, Play, PlusCircle, Power, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/PageHeader";
import { executionStatusTone, jobStatusTone, statusBadgeClass } from "@/lib/status";
import { deleteJob, duplicateJob, executeJob, listJobs, setJobStatus, type JobListItem, type JobStatus } from "./api";

const statusLabels: Record<JobStatus, string> = {
  active: "Ativo",
  inactive: "Inativo"
};

const destinationLabels: Record<JobListItem["destination_type"], string> = {
  file: "Arquivo JSON",
  postgres: "PostgreSQL",
  file_and_postgres: "JSON + PostgreSQL"
};

export function JobsPage() {
  const navigate = useNavigate();
  const [jobs, setJobs] = useState<JobListItem[]>([]);
  const [busyId, setBusyId] = useState<number | null>(null);

  async function refresh() {
    setJobs(await listJobs());
  }

  useEffect(() => {
    refresh().catch((error) => toast.error(error instanceof Error ? error.message : "Falha ao carregar jobs."));
  }, []);

  async function handleExecute(id: number) {
    setBusyId(id);
    try {
      const execution = await executeJob(id);
      toast.success(`Execução #${execution.id} iniciada (status: ${execution.status}).`);
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao executar o Job.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDuplicate(id: number) {
    setBusyId(id);
    try {
      await duplicateJob(id);
      toast.success("Job duplicado.");
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao duplicar o Job.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleStatus(job: JobListItem) {
    setBusyId(job.id);
    try {
      await setJobStatus(job.id, job.status === "active" ? "inactive" : "active");
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao alterar o status do Job.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(job: JobListItem) {
    if (!window.confirm(`Remover o Job "${job.name}"?`)) return;
    setBusyId(job.id);
    try {
      const result = await deleteJob(job.id);
      toast.success(result.message);
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao remover o Job.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div>
      <PageHeader
        title="Jobs"
        subtitle="Configure o que acontece com os dados extraídos de cada Report — destino, parâmetros e agendamento."
        actions={
          <Button asChild>
            <Link to="/jobs/new">
              <PlusCircle />
              Novo Job
            </Link>
          </Button>
        }
      />

      <Card>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nome</TableHead>
                <TableHead>Report</TableHead>
                <TableHead>Destino</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Última execução</TableHead>
                <TableHead className="text-right">Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {jobs.map((job) => (
                <TableRow key={job.id}>
                  <TableCell className="cursor-pointer font-medium" onClick={() => navigate(`/jobs/${job.id}`)}>
                    {job.name}
                  </TableCell>
                  <TableCell>{job.report_name}</TableCell>
                  <TableCell>{destinationLabels[job.destination_type]}</TableCell>
                  <TableCell>
                    <Badge className={statusBadgeClass(jobStatusTone[job.status] ?? "neutral")}>{statusLabels[job.status]}</Badge>
                  </TableCell>
                  <TableCell>
                    {job.last_execution_status ? (
                      <Badge className={statusBadgeClass(executionStatusTone[job.last_execution_status] ?? "neutral")}>
                        {job.last_execution_status}
                      </Badge>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" disabled={busyId === job.id} aria-label={`Ações de ${job.name}`}>
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => handleExecute(job.id)}>
                          <Play />
                          Executar
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => handleDuplicate(job.id)}>
                          <Copy />
                          Duplicar
                        </DropdownMenuItem>
                        <DropdownMenuItem asChild>
                          <Link to={`/history?jobId=${job.id}`}>
                            <History />
                            Histórico
                          </Link>
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => handleToggleStatus(job)}>
                          <Power />
                          {job.status === "active" ? "Desativar" : "Ativar"}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onClick={() => handleDelete(job)}>
                          <Trash2 />
                          Remover
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {jobs.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">Nenhum Job cadastrado ainda.</p> : null}
        </CardContent>
      </Card>
    </div>
  );
}
