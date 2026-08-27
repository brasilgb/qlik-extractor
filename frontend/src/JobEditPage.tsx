import { PlusCircle, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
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
  createJob,
  executeJob,
  getJob,
  listReports,
  updateJob,
  type CreateJobInput,
  type JobConcurrencyPolicy,
  type JobDestinationType,
  type JobParameterComputedKind,
  type JobParameterValueMode,
  type JobPersistStrategy,
  type Report
} from "./api";

const destinationLabels: Record<JobDestinationType, string> = {
  file: "Somente arquivo JSON",
  postgres: "PostgreSQL",
  file_and_postgres: "JSON e PostgreSQL"
};

const persistStrategyLabels: Record<JobPersistStrategy, string> = {
  append: "Adicionar novos registros (append)",
  replace: "Substituir os dados existentes (replace)",
  upsert: "Inserir ou atualizar pela chave (upsert)"
};

const concurrencyLabels: Record<JobConcurrencyPolicy, string> = {
  reject: "Rejeitar nova solicitação",
  allow: "Permitir execução paralela",
  queue: "Colocar na fila (ainda não implementado — hoje se comporta como 'rejeitar')"
};

const valueModeLabels: Record<JobParameterValueMode, string> = {
  fixed: "Valor fixo",
  manual: "Informado manualmente na execução",
  computed: "Calculado na execução"
};

const computedKindLabels: Record<JobParameterComputedKind, string> = {
  current_date: "Data atual",
  previous_day: "Dia anterior",
  first_day_of_month: "Primeiro dia do mês",
  last_day_of_month: "Último dia do mês",
  previous_month: "Mês anterior"
};

interface ParameterRow {
  fieldName: string;
  valueMode: JobParameterValueMode;
  fixedValue: string;
  computedKind: JobParameterComputedKind;
}

export function JobEditPage() {
  const { id } = useParams<{ id: string }>();
  const isNew = !id || id === "new";
  const jobId = isNew ? null : Number(id);
  const navigate = useNavigate();

  const [reports, setReports] = useState<Report[]>([]);
  const [busy, setBusy] = useState(false);
  const [execBusy, setExecBusy] = useState(false);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [reportId, setReportId] = useState<string>("");
  const [destinationType, setDestinationType] = useState<JobDestinationType>("file");
  const [outputFilenameMode, setOutputFilenameMode] = useState<"default" | "custom">("default");
  const [outputFilename, setOutputFilename] = useState("");
  const [outputDirectory, setOutputDirectory] = useState("");
  const [protectOutputFile, setProtectOutputFile] = useState(false);
  const [keyEventCheckExpression, setKeyEventCheckExpression] = useState("");
  const [pgSchema, setPgSchema] = useState("");
  const [pgTable, setPgTable] = useState("");
  const [pgPersistStrategy, setPgPersistStrategy] = useState<JobPersistStrategy>("append");
  const [pgUpsertKeys, setPgUpsertKeys] = useState("");
  const [pgBatchSize, setPgBatchSize] = useState(500);
  const [maxRetries, setMaxRetries] = useState(0);
  const [retryIntervalMs, setRetryIntervalMs] = useState(0);
  const [timeoutMs, setTimeoutMs] = useState(120000);
  const [concurrencyPolicy, setConcurrencyPolicy] = useState<JobConcurrencyPolicy>("reject");
  const [parameters, setParameters] = useState<ParameterRow[]>([]);
  const [newParam, setNewParam] = useState<ParameterRow>({ fieldName: "", valueMode: "fixed", fixedValue: "", computedKind: "current_date" });

  useEffect(() => {
    listReports()
      .then(setReports)
      .catch((error) => toast.error(error instanceof Error ? error.message : "Falha ao carregar reports."));
  }, []);

  useEffect(() => {
    if (!jobId) return;
    getJob(jobId)
      .then((job) => {
        setName(job.name);
        setDescription(job.description ?? "");
        setReportId(String(job.report_id));
        setDestinationType(job.destination_type);
        setOutputFilenameMode(job.output_filename_mode);
        setOutputFilename(job.output_filename ?? "");
        setOutputDirectory(job.output_directory ?? "");
        setProtectOutputFile(job.protect_output_file);
        setKeyEventCheckExpression(job.key_event_check_expression ?? "");
        setPgSchema(job.pg_schema ?? "");
        setPgTable(job.pg_table ?? "");
        setPgPersistStrategy(job.pg_persist_strategy ?? "append");
        setPgUpsertKeys((job.pg_upsert_keys ?? []).join(", "));
        setPgBatchSize(job.pg_batch_size);
        setMaxRetries(job.max_retries);
        setRetryIntervalMs(job.retry_interval_ms);
        setTimeoutMs(job.timeout_ms);
        setConcurrencyPolicy(job.concurrency_policy);
        setParameters(
          job.parameters.map((p) => ({
            fieldName: p.field_name,
            valueMode: p.value_mode,
            fixedValue: p.fixed_value ?? "",
            computedKind: p.computed_kind ?? "current_date"
          }))
        );
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : "Falha ao carregar o Job."));
  }, [jobId]);

  function addParameter() {
    if (!newParam.fieldName.trim()) return;
    setParameters((prev) => [...prev, newParam]);
    setNewParam({ fieldName: "", valueMode: "fixed", fixedValue: "", computedKind: "current_date" });
  }

  function removeParameter(index: number) {
    setParameters((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const input: CreateJobInput = {
        name,
        description: description || null,
        reportId: Number(reportId),
        destinationType,
        outputFilenameMode,
        outputFilename: outputFilenameMode === "custom" ? outputFilename || null : null,
        outputDirectory: outputDirectory || null,
        protectOutputFile,
        keyEventCheckExpression: keyEventCheckExpression || null,
        pgSchema: destinationType !== "file" ? pgSchema || null : null,
        pgTable: destinationType !== "file" ? pgTable || null : null,
        pgPersistStrategy: destinationType !== "file" ? pgPersistStrategy : null,
        pgUpsertKeys:
          destinationType !== "file" && pgPersistStrategy === "upsert"
            ? pgUpsertKeys.split(",").map((k) => k.trim()).filter(Boolean)
            : null,
        pgBatchSize,
        maxRetries,
        retryIntervalMs,
        timeoutMs,
        concurrencyPolicy,
        parameters: parameters.map((p, index) => ({
          fieldName: p.fieldName,
          valueMode: p.valueMode,
          fixedValue: p.valueMode === "fixed" ? p.fixedValue : null,
          computedKind: p.valueMode === "computed" ? p.computedKind : null,
          sortOrder: index
        }))
      };

      if (jobId) {
        await updateJob(jobId, input);
        toast.success("Job salvo.");
      } else {
        const created = await createJob(input);
        toast.success("Job criado.");
        navigate(`/jobs/${created.id}`, { replace: true });
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao salvar o Job.");
    } finally {
      setBusy(false);
    }
  }

  async function handleExecuteNow() {
    if (!jobId) return;
    setExecBusy(true);
    try {
      const execution = await executeJob(jobId);
      toast.success(`Execução #${execution.id} — status: ${execution.status}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao executar o Job.");
    } finally {
      setExecBusy(false);
    }
  }

  return (
    <div>
      <PageHeader
        title={isNew ? "Novo Job" : "Editar Job"}
        subtitle="Configure o que acontece com os dados extraídos de um Report — destino, parâmetros e concorrência."
      />

      <form onSubmit={handleSave} className="grid gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Identificação</CardTitle>
          </CardHeader>
          <CardContent className="grid max-w-xl gap-5">
            <div className="grid gap-2">
              <Label htmlFor="job-name">Nome</Label>
              <Input id="job-name" value={name} onChange={(e) => setName(e.target.value)} required minLength={3} disabled={busy} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="job-description">Descrição</Label>
              <Input id="job-description" value={description} onChange={(e) => setDescription(e.target.value)} disabled={busy} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Report associado</CardTitle>
          </CardHeader>
          <CardContent className="max-w-xl">
            <div className="grid gap-2">
              <Label htmlFor="job-report">Report</Label>
              <Select value={reportId} onValueChange={setReportId} disabled={busy}>
                <SelectTrigger id="job-report" className="w-full">
                  <SelectValue placeholder="Selecione..." />
                </SelectTrigger>
                <SelectContent>
                  {reports.map((report) => (
                    <SelectItem key={report.id} value={String(report.id)}>
                      {report.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Parâmetros</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <p className="text-sm text-muted-foreground">
              Cada parâmetro vira uma seleção de campo no Qlik antes da extração — use para filtrar por data, filial etc.
            </p>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Campo</TableHead>
                  <TableHead>Origem do valor</TableHead>
                  <TableHead className="text-right">Ação</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {parameters.map((param, index) => (
                  <TableRow key={index}>
                    <TableCell>{param.fieldName}</TableCell>
                    <TableCell>
                      {valueModeLabels[param.valueMode]}
                      {param.valueMode === "fixed" ? `: ${param.fixedValue}` : ""}
                      {param.valueMode === "computed" ? `: ${computedKindLabels[param.computedKind]}` : ""}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => removeParameter(index)}>
                        <Trash2 />
                        Remover
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {parameters.length === 0 ? <p className="text-sm text-muted-foreground">Nenhum parâmetro configurado.</p> : null}

            {/* Não é um <form> — já estamos dentro do <form> de Salvar do Job; um
                <form> aninhado é HTML inválido e o navegador o ignora/achata,
                fazendo "Adicionar" submeter a página inteira em vez de só
                acrescentar a linha. */}
            <div className="flex flex-wrap items-end gap-2">
              <div className="grid gap-2">
                <Label htmlFor="new-param-field">Campo Qlik</Label>
                <Input
                  id="new-param-field"
                  placeholder="Nome do campo Qlik"
                  value={newParam.fieldName}
                  onChange={(e) => setNewParam((p) => ({ ...p, fieldName: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addParameter();
                    }
                  }}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="new-param-mode">Origem do valor</Label>
                <Select value={newParam.valueMode} onValueChange={(v) => setNewParam((p) => ({ ...p, valueMode: v as JobParameterValueMode }))}>
                  <SelectTrigger id="new-param-mode" className="w-56">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(valueModeLabels) as JobParameterValueMode[]).map((mode) => (
                      <SelectItem key={mode} value={mode}>
                        {valueModeLabels[mode]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {newParam.valueMode === "fixed" ? (
                <div className="grid gap-2">
                  <Label htmlFor="new-param-value">Valor</Label>
                  <Input
                    id="new-param-value"
                    placeholder="Valor"
                    value={newParam.fixedValue}
                    onChange={(e) => setNewParam((p) => ({ ...p, fixedValue: e.target.value }))}
                  />
                </div>
              ) : null}
              {newParam.valueMode === "computed" ? (
                <div className="grid gap-2">
                  <Label htmlFor="new-param-computed">Cálculo</Label>
                  <Select value={newParam.computedKind} onValueChange={(v) => setNewParam((p) => ({ ...p, computedKind: v as JobParameterComputedKind }))}>
                    <SelectTrigger id="new-param-computed" className="w-56">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(computedKindLabels) as JobParameterComputedKind[]).map((kind) => (
                        <SelectItem key={kind} value={kind}>
                          {computedKindLabels[kind]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              <Button type="button" variant="outline" onClick={addParameter}>
                <PlusCircle />
                Adicionar
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Destino</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-6">
            <div className="grid max-w-xl gap-2">
              <Label htmlFor="job-destination-type">Tipo de destino</Label>
              <Select value={destinationType} onValueChange={(v) => setDestinationType(v as JobDestinationType)} disabled={busy}>
                <SelectTrigger id="job-destination-type" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(destinationLabels) as JobDestinationType[]).map((type) => (
                    <SelectItem key={type} value={type}>
                      {destinationLabels[type]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {destinationType !== "postgres" ? (
              <div className="grid max-w-xl gap-5 border-t pt-6">
                <h3 className="text-sm font-semibold">Destino JSON</h3>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="job-default-filename"
                    checked={outputFilenameMode === "default"}
                    onCheckedChange={(checked) => setOutputFilenameMode(checked ? "default" : "custom")}
                    disabled={busy}
                  />
                  <Label htmlFor="job-default-filename" className="font-normal">
                    Usar nome de arquivo padrão
                  </Label>
                </div>
                {outputFilenameMode === "custom" ? (
                  <div className="grid gap-2">
                    <Label htmlFor="job-output-filename">Nome do arquivo</Label>
                    <Input id="job-output-filename" value={outputFilename} onChange={(e) => setOutputFilename(e.target.value)} disabled={busy} />
                  </div>
                ) : null}
                <div className="grid gap-2">
                  <Label htmlFor="job-output-directory">Diretório de saída (dentro do volume de saída do sistema)</Label>
                  <Input
                    id="job-output-directory"
                    value={outputDirectory}
                    onChange={(e) => setOutputDirectory(e.target.value)}
                    placeholder="ex.: Lojas/Rel_faturamento"
                    disabled={busy}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="job-protect-file"
                    checked={protectOutputFile}
                    onCheckedChange={(checked) => setProtectOutputFile(checked === true)}
                    disabled={busy}
                  />
                  <Label htmlFor="job-protect-file" className="font-normal">
                    Protect Output File (não sobrescrever se já existir)
                  </Label>
                </div>
              </div>
            ) : null}

            {destinationType !== "file" ? (
              <div className="grid max-w-xl gap-5 border-t pt-6">
                <h3 className="text-sm font-semibold">Destino PostgreSQL</h3>
                <div className="grid gap-2">
                  <Label htmlFor="job-pg-schema">Schema</Label>
                  <Input id="job-pg-schema" value={pgSchema} onChange={(e) => setPgSchema(e.target.value)} disabled={busy} />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="job-pg-table">Tabela</Label>
                  <Input id="job-pg-table" value={pgTable} onChange={(e) => setPgTable(e.target.value)} disabled={busy} />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="job-pg-strategy">Estratégia de persistência</Label>
                  <Select value={pgPersistStrategy} onValueChange={(v) => setPgPersistStrategy(v as JobPersistStrategy)} disabled={busy}>
                    <SelectTrigger id="job-pg-strategy" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(persistStrategyLabels) as JobPersistStrategy[]).map((strategy) => (
                        <SelectItem key={strategy} value={strategy}>
                          {persistStrategyLabels[strategy]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {pgPersistStrategy === "upsert" ? (
                  <div className="grid gap-2">
                    <Label htmlFor="job-pg-upsert-keys">Campos-chave do upsert (separados por vírgula)</Label>
                    <Input id="job-pg-upsert-keys" value={pgUpsertKeys} onChange={(e) => setPgUpsertKeys(e.target.value)} disabled={busy} />
                  </div>
                ) : null}
                <div className="grid gap-2">
                  <Label htmlFor="job-pg-batch-size">Tamanho do lote</Label>
                  <Input
                    id="job-pg-batch-size"
                    type="number"
                    min={1}
                    value={pgBatchSize}
                    onChange={(e) => setPgBatchSize(Number(e.target.value))}
                    disabled={busy}
                  />
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Tentativas, timeout e concorrência</CardTitle>
          </CardHeader>
          <CardContent className="grid max-w-xl gap-5">
            <div className="grid gap-2">
              <Label htmlFor="job-max-retries">Número máximo de tentativas</Label>
              <Input id="job-max-retries" type="number" min={0} value={maxRetries} onChange={(e) => setMaxRetries(Number(e.target.value))} disabled={busy} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="job-retry-interval">Intervalo entre tentativas (ms)</Label>
              <Input
                id="job-retry-interval"
                type="number"
                min={0}
                value={retryIntervalMs}
                onChange={(e) => setRetryIntervalMs(Number(e.target.value))}
                disabled={busy}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="job-timeout">Timeout da execução (ms)</Label>
              <Input id="job-timeout" type="number" min={1} value={timeoutMs} onChange={(e) => setTimeoutMs(Number(e.target.value))} disabled={busy} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="job-concurrency">Política de concorrência</Label>
              <Select value={concurrencyPolicy} onValueChange={(v) => setConcurrencyPolicy(v as JobConcurrencyPolicy)} disabled={busy}>
                <SelectTrigger id="job-concurrency" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(concurrencyLabels) as JobConcurrencyPolicy[]).map((policy) => (
                    <SelectItem key={policy} value={policy}>
                      {concurrencyLabels[policy]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="job-key-event">Expressão de checagem de evento-chave (evitar duplicidade)</Label>
              <Input
                id="job-key-event"
                value={keyEventCheckExpression}
                onChange={(e) => setKeyEventCheckExpression(e.target.value)}
                placeholder="Expressão Qlik opcional"
                disabled={busy}
              />
            </div>
          </CardContent>
        </Card>

        <div className="flex items-center gap-2">
          <Button type="submit" disabled={busy}>
            Salvar
          </Button>
          <Button type="button" variant="outline" asChild>
            <Link to="/jobs">Cancelar</Link>
          </Button>
          {jobId ? (
            <Button type="button" variant="secondary" onClick={handleExecuteNow} disabled={execBusy}>
              {execBusy ? "Executando..." : "Executar agora"}
            </Button>
          ) : null}
        </div>
      </form>
    </div>
  );
}
