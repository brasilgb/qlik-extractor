import { History, Pause, Play, PlusCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/PageHeader";
import { statusBadgeClass, taskStatusTone } from "@/lib/status";
import { describeTaskSchedule } from "@/lib/taskSchedule";
import { executeTask, listTasks, setTaskStatus, type Task, type TaskStatus } from "./api";

const statusLabels: Record<TaskStatus, string> = {
  active: "Ativa",
  paused: "Pausada",
  inactive: "Inativa"
};

export function TasksPage() {
  const navigate = useNavigate();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [busyId, setBusyId] = useState<number | null>(null);

  async function refresh() {
    setTasks(await listTasks());
  }

  useEffect(() => {
    refresh().catch((error) => toast.error(error instanceof Error ? error.message : "Falha ao carregar tarefas."));
  }, []);

  const taskNameById = useMemo(() => new Map(tasks.map((t) => [t.id, t.name])), [tasks]);

  async function handleExecute(id: number) {
    setBusyId(id);
    try {
      await executeTask(id);
      toast.success("Task executada.");
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao executar a Task.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleStatus(task: Task) {
    setBusyId(task.id);
    try {
      await setTaskStatus(task.id, task.status === "active" ? "paused" : "active");
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao alterar o status da Task.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div>
      <PageHeader
        title="Tarefas"
        subtitle="Agende Jobs para rodar automaticamente, ou dispare vários Jobs juntos manualmente."
        actions={
          <Button asChild>
            <Link to="/tasks/new">
              <PlusCircle />
              Nova Task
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
                <TableHead>Agenda</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Última execução</TableHead>
                <TableHead>Próxima execução</TableHead>
                <TableHead className="text-right">Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.map((task) => (
                <TableRow key={task.id}>
                  <TableCell className="cursor-pointer font-medium" onClick={() => navigate(`/tasks/${task.id}`)}>
                    {task.name}
                  </TableCell>
                  <TableCell>{describeTaskSchedule(task, taskNameById)}</TableCell>
                  <TableCell>
                    <Badge className={statusBadgeClass(taskStatusTone[task.status] ?? "neutral")}>{statusLabels[task.status]}</Badge>
                  </TableCell>
                  <TableCell>{task.last_run_status ?? "—"}</TableCell>
                  <TableCell>{task.next_run_at ? new Date(task.next_run_at).toLocaleString("pt-BR") : "—"}</TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      <Button variant="ghost" size="sm" disabled={busyId === task.id} onClick={() => handleExecute(task.id)}>
                        <Play />
                        Executar
                      </Button>
                      <Button variant="ghost" size="sm" asChild>
                        <Link to={`/history?taskId=${task.id}`}>
                          <History />
                          Histórico
                        </Link>
                      </Button>
                      <Button variant="ghost" size="sm" disabled={busyId === task.id} onClick={() => handleToggleStatus(task)}>
                        {task.status === "active" ? <Pause /> : <Play />}
                        {task.status === "active" ? "Pausar" : "Ativar"}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {tasks.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma tarefa cadastrada ainda.</p> : null}
        </CardContent>
      </Card>
    </div>
  );
}
