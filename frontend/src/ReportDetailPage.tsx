import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/PageHeader";
import { reportStatusTone, statusBadgeClass } from "@/lib/status";
import {
  getReport,
  listAppsByConnection,
  pasteTemplateJson,
  previewReportExtraction,
  updateReport,
  uploadTemplateFile,
  validateReport,
  type AppSummary,
  type PreviewReportResult,
  type ReportDetail,
  type TemplateUploadResult,
  type ValidateReportResult
} from "./api";

type UploadMode = "file" | "paste";

const statusLabels: Record<ReportDetail["status"], string> = {
  draft: "Rascunho",
  mapping: "Aguardando ligação",
  valid: "Válido",
  published: "Publicado",
  disabled: "Desativado"
};

export function ReportDetailPage() {
  const { id } = useParams<{ id: string }>();
  const reportId = Number(id);

  const [report, setReport] = useState<ReportDetail | null>(null);
  const [mode, setMode] = useState<UploadMode>("file");
  const [pastedJson, setPastedJson] = useState("");
  const [lastUpload, setLastUpload] = useState<TemplateUploadResult | null>(null);
  const [lastValidation, setLastValidation] = useState<ValidateReportResult | null>(null);
  const [preview, setPreview] = useState<PreviewReportResult | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editingName, setEditingName] = useState("");
  const [editingDescription, setEditingDescription] = useState("");
  const [apps, setApps] = useState<AppSummary[]>([]);
  const [editingAppId, setEditingAppId] = useState<string>("");

  async function refresh() {
    const data = await getReport(reportId);
    setReport(data);
    setEditingName(data.name);
    setEditingDescription(data.description ?? "");
    setEditingAppId(String(data.app_id));
    setApps(await listAppsByConnection(data.connection_id));
  }

  async function handleSaveIdentity(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const appIdChanged = report && Number(editingAppId) !== report.app_id;
    if (
      appIdChanged &&
      report?.active_template_version_id &&
      !window.confirm(
        "Trocar a Aplicação limpa a ligação de todas as Tags deste Report (elas apontam para o catálogo do app antigo) — o Report volta para 'Aguardando ligação' e será preciso religar as Tags pela tela de Tags. Continuar?"
      )
    ) {
      return;
    }

    setBusy(true);
    try {
      await updateReport(reportId, {
        name: editingName,
        description: editingDescription || undefined,
        app_id: appIdChanged ? Number(editingAppId) : undefined
      });
      await refresh();
      toast.success(appIdChanged ? "Report salvo — religue as Tags antes de publicar de novo." : "Report salvo.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao salvar o report.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!Number.isFinite(reportId)) return;
    refresh().catch((error) => toast.error(error instanceof Error ? error.message : "Falha ao carregar report."));
  }, [reportId]);

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      const result = await uploadTemplateFile(reportId, file);
      setLastUpload(result);
      setLastValidation(null);
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha no upload do template.");
    } finally {
      setBusy(false);
      event.target.value = "";
    }
  }

  async function handlePasteSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const parsed = JSON.parse(pastedJson);
      const result = await pasteTemplateJson(reportId, parsed);
      setLastUpload(result);
      setLastValidation(null);
      await refresh();
    } catch (error) {
      toast.error(
        error instanceof SyntaxError
          ? "JSON inválido — verifique a sintaxe antes de enviar."
          : error instanceof Error
            ? error.message
            : "Falha ao enviar template."
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleValidate() {
    setBusy(true);
    try {
      setLastValidation(await validateReport(reportId));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao validar.");
    } finally {
      setBusy(false);
    }
  }

  // Prévia completa da extração (correio.md §27): resolve as Tags contra o
  // Qlik real, mas não publica nem grava nada — só leitura, pode ser chamada
  // quantas vezes o operador quiser antes de publicar o Report.
  async function handlePreview() {
    setPreviewBusy(true);
    try {
      setPreview(await previewReportExtraction(reportId));
    } catch (error) {
      setPreview(null);
      toast.error(error instanceof Error ? error.message : "Falha ao gerar a prévia da extração.");
    } finally {
      setPreviewBusy(false);
    }
  }

  if (!report) {
    return <p className="text-sm text-muted-foreground">Carregando...</p>;
  }

  return (
    <div>
      <PageHeader
        title={report.name}
        subtitle={report.description || "Sem descrição."}
        actions={<Badge className={statusBadgeClass(reportStatusTone[report.status] ?? "neutral")}>{statusLabels[report.status]}</Badge>}
      />

      <div className="grid gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Detalhes do Report</CardTitle>
          </CardHeader>
          <form onSubmit={handleSaveIdentity}>
            <CardContent className="grid max-w-xl gap-5">
              <div className="grid gap-2">
                <Label htmlFor="report-name">Nome</Label>
                <Input id="report-name" value={editingName} onChange={(e) => setEditingName(e.target.value)} required minLength={3} disabled={busy} />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="report-description">Descrição</Label>
                <Input id="report-description" value={editingDescription} onChange={(e) => setEditingDescription(e.target.value)} disabled={busy} />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="report-app">Aplicação</Label>
                <Select value={editingAppId} onValueChange={setEditingAppId} disabled={busy}>
                  <SelectTrigger id="report-app" className="w-full">
                    <SelectValue placeholder="Selecione uma aplicação" />
                  </SelectTrigger>
                  <SelectContent>
                    {apps.map((app) => (
                      <SelectItem key={app.id} value={String(app.id)}>
                        {app.name} — {app.qlik_app_id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {report.active_template_version_id && Number(editingAppId) !== report.app_id ? (
                  <p className="text-xs text-destructive">
                    Trocar a Aplicação vai limpar a ligação de todas as Tags deste Report — será preciso religá-las.
                  </p>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <Button type="submit" disabled={busy}>
                  Salvar
                </Button>
                <Button variant="outline" asChild>
                  <Link to="/reports">Cancelar</Link>
                </Button>
                {report.active_template_version_id ? (
                  <Button variant="secondary" asChild>
                    <Link to={`/reports/${reportId}/tags`}>Tags</Link>
                  </Button>
                ) : null}
              </div>
            </CardContent>
          </form>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Template do Report</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-5">
            {report.activeTemplateVersion ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                <dt className="text-muted-foreground">Nome do arquivo do template</dt>
                <dd className="font-medium">{report.activeTemplateVersion.original_file_name}</dd>
                <dt className="text-muted-foreground">Versão ativa</dt>
                <dd className="font-medium">v{report.activeTemplateVersion.version}</dd>
                <dt className="text-muted-foreground">SHA-256</dt>
                <dd className="break-all font-mono text-xs">{report.activeTemplateVersion.sha256}</dd>
              </dl>
            ) : (
              <p className="text-sm text-muted-foreground">Nenhum template enviado ainda.</p>
            )}

            <Tabs value={mode} onValueChange={(v) => setMode(v as UploadMode)}>
              <TabsList>
                <TabsTrigger value="file">Upload de arquivo</TabsTrigger>
                <TabsTrigger value="paste">Colar JSON</TabsTrigger>
              </TabsList>
              <TabsContent value="file" className="pt-2">
                <Label
                  htmlFor="template-file"
                  className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed p-8 text-center text-sm text-muted-foreground hover:border-primary/50"
                >
                  Selecione um arquivo .json
                  <Input id="template-file" type="file" accept="application/json" className="w-auto" onChange={handleFileChange} disabled={busy} />
                </Label>
              </TabsContent>
              <TabsContent value="paste" className="pt-2">
                <form onSubmit={handlePasteSubmit} className="grid gap-3">
                  <Textarea
                    rows={10}
                    className="font-mono text-sm"
                    placeholder="Cole aqui o JSON do template (contrato canônico ou registro de exemplo legado)"
                    value={pastedJson}
                    onChange={(e) => setPastedJson(e.target.value)}
                    disabled={busy}
                  />
                  <Button type="submit" disabled={busy || !pastedJson.trim()} className="w-fit">
                    Enviar template
                  </Button>
                </form>
              </TabsContent>
            </Tabs>

            {lastUpload ? (
              <Alert>
                <CheckCircle2 />
                <AlertDescription>
                  Versão {lastUpload.version} recebida — {lastUpload.tagCount} Tag(s) detectada(s).{" "}
                  {lastUpload.tagCount > 0 ? "Use o botão Tags para ligá-las a uma origem." : "Nenhum marcador #tag encontrado neste template."}
                </AlertDescription>
              </Alert>
            ) : null}
          </CardContent>
        </Card>

        {report.activeTemplateVersion ? (
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle>Validação</CardTitle>
              <Button variant="outline" size="sm" onClick={handleValidate} disabled={busy}>
                Revalidar
              </Button>
            </CardHeader>
            <CardContent>
              {lastValidation ? (
                <Alert variant={lastValidation.valid ? "default" : "destructive"}>
                  {lastValidation.valid ? <CheckCircle2 /> : <AlertCircle />}
                  <AlertTitle>
                    Report {lastValidation.valid ? "válido" : "com pendências"} (versão {lastValidation.templateVersion}).
                  </AlertTitle>
                  <AlertDescription>
                    {lastValidation.errors.length > 0 ? (
                      <ul className="list-disc pl-4">
                        {lastValidation.errors.map((err, idx) => (
                          <li key={idx}>
                            <strong>{err.tag}:</strong> {err.message}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    <p className="mt-1">{lastValidation.note}</p>
                  </AlertDescription>
                </Alert>
              ) : (
                <p className="text-sm text-muted-foreground">Clique em "Revalidar" para conferir se todas as Tags obrigatórias estão ligadas.</p>
              )}
            </CardContent>
          </Card>
        ) : null}

        {report.status === "valid" || report.status === "published" ? (
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle>Prévia da extração</CardTitle>
              <Button variant="outline" size="sm" onClick={handlePreview} disabled={previewBusy}>
                {previewBusy ? "Gerando..." : "Gerar prévia"}
              </Button>
            </CardHeader>
            <CardContent className="grid gap-3">
              <p className="text-sm text-muted-foreground">
                Roda a extração completa contra o Qlik agora mesmo, mas não publica nem grava nenhum arquivo — use para conferir o JSON
                final antes de publicar o Report.
              </p>
              {preview ? (
                <Alert>
                  <CheckCircle2 />
                  <AlertDescription>
                    <p>{preview.rowCount} linha(s) resolvida(s) no maior grupo.</p>
                    <pre className="mt-2 max-h-104 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs">
                      {JSON.stringify(preview.data, null, 2)}
                    </pre>
                  </AlertDescription>
                </Alert>
              ) : null}
            </CardContent>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
