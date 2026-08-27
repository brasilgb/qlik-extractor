import { ArrowDown, ArrowUp, PlusCircle, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/PageHeader";
import {
  createTask,
  executeTask,
  getTask,
  listJobs,
  listTasks,
  updateTask,
  type CreateTaskInput,
  type JobListItem,
  type Task,
  type TaskExecutionMode,
  type TaskFailurePolicy,
  type TaskJobRow,
  type TaskTriggerType
} from "./api";

const triggerLabels: Record<TaskTriggerType, string> = {
  manual: "Manual",
  datetime: "Data e hora específica",
  interval: "Repetir a cada X minutos",
  daily: "Diário",
  weekly: "Semanal (dias da semana)",
  monthly: "Mensal",
  cron: "Expressão cron",
  after_task: "Após outra Task"
};

const failurePolicyLabels: Record<TaskFailurePolicy, string> = {
  stop_on_error: "Interromper os Jobs seguintes quando um falhar",
  continue_on_error: "Registrar a falha e continuar os demais Jobs"
};

const weekdayLabels = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

export function TaskEditPage() {
  const { id } = useParams<{ id: string }>();
  const isNew = !id || id === "new";
  const taskId = isNew ? null : Number(id);
  const navigate = useNavigate();

  const [jobs, setJobs] = useState<JobListItem[]>([]);
  const [allTasks, setAllTasks] = useState<Task[]>([]);
  const [busy, setBusy] = useState(false);
  const [execBusy, setExecBusy] = useState(false);
  const [nextRunPreview, setNextRunPreview] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [triggerType, setTriggerType] = useState<TaskTriggerType>("manual");
  const [timezone, setTimezone] = useState("America/Sao_Paulo");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [intervalMinutes, setIntervalMinutes] = useState(60);
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>([]);
  const [timeOfDay, setTimeOfDay] = useState("08:00");
  const [cronExpression, setCronExpression] = useState("");
  const [executionMode, setExecutionMode] = useState<TaskExecutionMode>("sequential");
  const [failurePolicy, setFailurePolicy] = useState<TaskFailurePolicy>("stop_on_error");
  const [afterTaskId, setAfterTaskId] = useState("");
  const [runOnParentFailure, setRunOnParentFailure] = useState(false);
  const [selectedJobs, setSelectedJobs] = useState<TaskJobRow[]>([]);
  const [newJobId, setNewJobId] = useState("");

  useEffect(() => {
    listJobs()
      .then(setJobs)
      .catch((error) => toast.error(error instanceof Error ? error.message : "Falha ao carregar Jobs."));
    listTasks()
      .then(setAllTasks)
      .catch((error) => toast.error(error instanceof Error ? error.message : "Falha ao carregar Tasks."));
  }, []);

  useEffect(() => {
    if (!taskId) return;
    getTask(taskId)
      .then((task) => {
        setName(task.name);
        setDescription(task.description ?? "");
        setTriggerType(task.trigger_type);
        setTimezone(task.timezone);
        setStartsAt(task.starts_at ? task.starts_at.slice(0, 16) : "");
        setEndsAt(task.ends_at ? task.ends_at.slice(0, 16) : "");
        setIntervalMinutes(task.interval_seconds ? Math.round(task.interval_seconds / 60) : 60);
        setDaysOfWeek(task.days_of_week ?? []);
        setTimeOfDay(task.time_of_day ? task.time_of_day.slice(0, 5) : "08:00");
        setCronExpression(task.cron_expression ?? "");
        setExecutionMode(task.execution_mode);
        setFailurePolicy(task.failure_policy);
        setAfterTaskId(task.after_task_id ? String(task.after_task_id) : "");
        setRunOnParentFailure(task.run_on_parent_failure);
        setSelectedJobs(task.jobs);
        setNextRunPreview(task.next_run_at ? new Date(task.next_run_at).toLocaleString("pt-BR") : null);
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : "Falha ao carregar a Task."));
  }, [taskId]);

  const availableParentTasks = useMemo(() => allTasks.filter((t) => t.id !== taskId), [allTasks, taskId]);

  const availableJobs = useMemo(
    () => jobs.filter((job) => !selectedJobs.some((sj) => sj.job_id === job.id)),
    [jobs, selectedJobs]
  );

  function toggleDay(day: number) {
    setDaysOfWeek((prev) => (prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort()));
  }

  function addJob() {
    const job = jobs.find((j) => j.id === Number(newJobId));
    if (!job) return;
    setSelectedJobs((prev) => [
      ...prev,
      { id: 0, task_id: taskId ?? 0, job_id: job.id, sort_order: prev.length, job_name: job.name, report_id: job.report_id }
    ]);
    setNewJobId("");
  }

  function removeJob(index: number) {
    setSelectedJobs((prev) => prev.filter((_, i) => i !== index));
  }

  function moveJob(index: number, direction: -1 | 1) {
    setSelectedJobs((prev) => {
      const next = [...prev];
      const target = index + direction;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const input: CreateTaskInput = {
        name,
        description: description || null,
        triggerType,
        timezone,
        startsAt: startsAt ? new Date(startsAt).toISOString() : null,
        endsAt: endsAt ? new Date(endsAt).toISOString() : null,
        intervalSeconds: triggerType === "interval" ? intervalMinutes * 60 : null,
        daysOfWeek: triggerType === "weekly" ? daysOfWeek : null,
        timeOfDay: ["daily", "weekly", "monthly"].includes(triggerType) ? `${timeOfDay}:00` : null,
        cronExpression: triggerType === "cron" ? cronExpression : null,
        executionMode,
        failurePolicy,
        afterTaskId: triggerType === "after_task" ? Number(afterTaskId) : null,
        runOnParentFailure: triggerType === "after_task" ? runOnParentFailure : false,
        jobIds: selectedJobs.map((j) => j.job_id)
      };

      if (triggerType === "after_task" && !afterTaskId) {
        toast.error("Selecione a Task que deve preceder esta.");
        setBusy(false);
        return;
      }

      if (taskId) {
        const task = await updateTask(taskId, input);
        setNextRunPreview(task.next_run_at ? new Date(task.next_run_at).toLocaleString("pt-BR") : null);
        toast.success("Task salva.");
      } else {
        const created = await createTask(input);
        toast.success("Task criada.");
        navigate(`/tasks/${created.id}`, { replace: true });
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao salvar a Task.");
    } finally {
      setBusy(false);
    }
  }

  async function handleExecuteNow() {
    if (!taskId) return;
    setExecBusy(true);
    try {
      await executeTask(taskId);
      toast.success("Task executada — veja o resultado no Histórico.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao executar a Task.");
    } finally {
      setExecBusy(false);
    }
  }

  return (
    <div>
      <PageHeader title={isNew ? "Nova Task" : "Editar Task"} subtitle="Dispara um ou mais Jobs manualmente ou por agendamento." />

      <form onSubmit={handleSave} className="grid gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Identificação</CardTitle>
          </CardHeader>
          <CardContent className="grid max-w-xl gap-5">
            <div className="grid gap-2">
              <Label htmlFor="task-name">Nome</Label>
              <Input id="task-name" value={name} onChange={(e) => setName(e.target.value)} required minLength={3} disabled={busy} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="task-description">Descrição</Label>
              <Input id="task-description" value={description} onChange={(e) => setDescription(e.target.value)} disabled={busy} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Agendamento</CardTitle>
          </CardHeader>
          <CardContent className="grid max-w-xl gap-5">
            <div className="grid gap-2">
              <Label htmlFor="task-trigger">Tipo de disparo</Label>
              <Select value={triggerType} onValueChange={(v) => setTriggerType(v as TaskTriggerType)} disabled={busy}>
                <SelectTrigger id="task-trigger" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(triggerLabels) as TaskTriggerType[]).map((type) => (
                    <SelectItem key={type} value={type}>
                      {triggerLabels[type]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {triggerType !== "after_task" ? (
              <div className="grid gap-2">
                <Label htmlFor="task-timezone">Fuso horário</Label>
                <Input id="task-timezone" value={timezone} onChange={(e) => setTimezone(e.target.value)} disabled={busy} />
              </div>
            ) : null}
            {triggerType !== "after_task" ? (
              <div className="grid gap-2">
                <Label htmlFor="task-starts-at">Data e hora inicial</Label>
                <Input id="task-starts-at" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} disabled={busy} />
              </div>
            ) : null}
            {triggerType !== "after_task" ? (
              <div className="grid gap-2">
                <Label htmlFor="task-ends-at">Data e hora final (opcional)</Label>
                <Input id="task-ends-at" type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} disabled={busy} />
              </div>
            ) : null}

            {triggerType === "interval" ? (
              <div className="grid gap-2">
                <Label htmlFor="task-interval">Repetir a cada (minutos)</Label>
                <Input
                  id="task-interval"
                  type="number"
                  min={1}
                  value={intervalMinutes}
                  onChange={(e) => setIntervalMinutes(Number(e.target.value))}
                  disabled={busy}
                />
                <p className="text-xs text-muted-foreground">
                  Combine com "Data e hora inicial/final" para limitar o período em que a Task deve repetir.
                </p>
              </div>
            ) : null}

            {triggerType === "after_task" ? (
              <div className="grid gap-2">
                <Label htmlFor="task-after-task">Executar após a Task</Label>
                <Select value={afterTaskId} onValueChange={setAfterTaskId} disabled={busy}>
                  <SelectTrigger id="task-after-task" className="w-full">
                    <SelectValue placeholder="Selecione a Task..." />
                  </SelectTrigger>
                  <SelectContent>
                    {availableParentTasks.map((t) => (
                      <SelectItem key={t.id} value={String(t.id)}>
                        {t.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <div className="flex items-center gap-2 pt-1">
                  <Checkbox
                    id="task-run-on-parent-failure"
                    checked={runOnParentFailure}
                    onCheckedChange={(checked) => setRunOnParentFailure(checked === true)}
                    disabled={busy}
                  />
                  <Label htmlFor="task-run-on-parent-failure" className="font-normal">
                    Disparar mesmo se a Task anterior falhar
                  </Label>
                </div>
              </div>
            ) : null}

            {["daily", "weekly", "monthly"].includes(triggerType) ? (
              <div className="grid gap-2">
                <Label htmlFor="task-time-of-day">Horário de execução</Label>
                <Input id="task-time-of-day" type="time" value={timeOfDay} onChange={(e) => setTimeOfDay(e.target.value)} disabled={busy} />
              </div>
            ) : null}

            {triggerType === "weekly" ? (
              <div className="grid gap-2">
                <Label>Dias da semana</Label>
                <div className="flex flex-wrap gap-1">
                  {weekdayLabels.map((label, day) => (
                    <Button
                      type="button"
                      key={day}
                      variant={daysOfWeek.includes(day) ? "default" : "outline"}
                      size="sm"
                      onClick={() => toggleDay(day)}
                      disabled={busy}
                    >
                      {label.slice(0, 3)}
                    </Button>
                  ))}
                </div>
              </div>
            ) : null}

            {triggerType === "cron" ? (
              <div className="grid gap-2">
                <Label htmlFor="task-cron">Expressão cron</Label>
                <Input
                  id="task-cron"
                  value={cronExpression}
                  onChange={(e) => setCronExpression(e.target.value)}
                  placeholder="ex.: 0 3 * * *"
                  disabled={busy}
                />
              </div>
            ) : null}

            {triggerType === "after_task" ? (
              <p className="text-xs text-muted-foreground">
                Disparada automaticamente assim que a Task selecionada terminar — não aparece no agendamento por data/hora.
              </p>
            ) : nextRunPreview ? (
              <p className="text-xs text-muted-foreground">Próxima execução prevista: {nextRunPreview}</p>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Jobs associados</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-24">Ordem</TableHead>
                  <TableHead>Job</TableHead>
                  <TableHead className="text-right">Ação</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {selectedJobs.map((job, index) => (
                  <TableRow key={job.job_id}>
                    <TableCell>
                      <div className="flex gap-1">
                        <Button type="button" variant="ghost" size="icon" className="size-7" onClick={() => moveJob(index, -1)} disabled={index === 0}>
                          <ArrowUp className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7"
                          onClick={() => moveJob(index, 1)}
                          disabled={index === selectedJobs.length - 1}
                        >
                          <ArrowDown className="size-3.5" />
                        </Button>
                      </div>
                    </TableCell>
                    <TableCell>{job.job_name}</TableCell>
                    <TableCell className="text-right">
                      <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => removeJob(index)}>
                        <Trash2 />
                        Remover
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {selectedJobs.length === 0 ? <p className="text-sm text-muted-foreground">Nenhum Job associado ainda.</p> : null}

            {/* Não é <form> — já estamos dentro do <form> de Salvar da Task. */}
            <div className="flex items-end gap-2">
              <div className="grid max-w-xs flex-1 gap-2">
                <Label htmlFor="task-add-job">Adicionar Job</Label>
                <Select value={newJobId} onValueChange={setNewJobId}>
                  <SelectTrigger id="task-add-job" className="w-full">
                    <SelectValue placeholder="Selecione um Job..." />
                  </SelectTrigger>
                  <SelectContent>
                    {availableJobs.map((job) => (
                      <SelectItem key={job.id} value={String(job.id)}>
                        {job.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button type="button" variant="outline" onClick={addJob} disabled={!newJobId}>
                <PlusCircle />
                Adicionar
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Ordem, modo de execução e política de falhas</CardTitle>
          </CardHeader>
          <CardContent className="grid max-w-xl gap-5">
            <div className="grid gap-2">
              <Label htmlFor="task-execution-mode">Forma de execução</Label>
              <Select value={executionMode} onValueChange={(v) => setExecutionMode(v as TaskExecutionMode)} disabled={busy}>
                <SelectTrigger id="task-execution-mode" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="sequential">Sequencial</SelectItem>
                  <SelectItem value="parallel">Paralela</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="task-failure-policy">Comportamento em caso de falha</Label>
              <Select value={failurePolicy} onValueChange={(v) => setFailurePolicy(v as TaskFailurePolicy)} disabled={busy}>
                <SelectTrigger id="task-failure-policy" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(failurePolicyLabels) as TaskFailurePolicy[]).map((policy) => (
                    <SelectItem key={policy} value={policy}>
                      {failurePolicyLabels[policy]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>

        <div className="flex items-center gap-2">
          <Button type="submit" disabled={busy}>
            Salvar
          </Button>
          <Button type="button" variant="outline" asChild>
            <Link to="/tasks">Cancelar</Link>
          </Button>
          {taskId ? (
            <Button type="button" variant="secondary" onClick={handleExecuteNow} disabled={execBusy}>
              {execBusy ? "Executando..." : "Executar agora"}
            </Button>
          ) : null}
        </div>
      </form>
    </div>
  );
}
