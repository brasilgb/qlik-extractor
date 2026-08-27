import { FileUp } from "lucide-react";
import { useState, type FormEvent, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { AlertCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PageHeader } from "@/components/PageHeader";
import { createReport, listConnections, listAppsByConnection, uploadTemplateFile, type AppSummary } from "./api";

export function NewReportPage() {
    const navigate = useNavigate();
    const [submitting, setSubmitting] = useState(false);

    // A conexão é única e configurada em "Configurações" — aqui só carregamos
    // as aplicações dela, sem expor um seletor de conexão nesta tela.
    const [connectionId, setConnectionId] = useState<number | null>(null);
    const [loadingConnection, setLoadingConnection] = useState(true);
    const [apps, setApps] = useState<AppSummary[]>([]);

    const [reportName, setReportName] = useState("");
    const [appId, setAppId] = useState<string>("");
    const [file, setFile] = useState<File | null>(null);

    useEffect(() => {
        listConnections()
            .then((connections) => {
                const current = connections[0] ?? null;
                setConnectionId(current?.id ?? null);
                return current ? listAppsByConnection(current.id) : [];
            })
            .then(setApps)
            .catch((error) => toast.error(error instanceof Error ? error.message : "Falha ao carregar aplicações."))
            .finally(() => setLoadingConnection(false));
    }, []);

    async function handleSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!connectionId) {
            toast.error("Nenhuma conexão configurada. Configure o servidor Qlik em Configurações antes de criar um report.");
            return;
        }
        if (!file) {
            toast.error("Por favor, selecione um arquivo de template.");
            return;
        }

        setSubmitting(true);
        try {
            const created = await createReport({ name: reportName, connection_id: connectionId, app_id: Number(appId) });
            await uploadTemplateFile(created.id, file);

            toast.success(`Report '${created.name}' criado com sucesso. Redirecionando...`);
            setTimeout(() => navigate(`/reports/${created.id}`), 1200);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : "Ocorreu um erro desconhecido.");
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <div>
            <PageHeader title="Novo Report de Extração" subtitle="Crie um novo report para extração de dados." />

            {!loadingConnection && !connectionId ? (
                <Alert variant="destructive">
                    <AlertCircle />
                    <AlertTitle>Nenhuma conexão configurada</AlertTitle>
                    <AlertDescription>
                        <Link to="/settings" className="underline underline-offset-2">
                            Configure o servidor Qlik
                        </Link>{" "}
                        antes de criar um report.
                    </AlertDescription>
                </Alert>
            ) : (
                <Card className="max-w-xl">
                    <CardHeader>
                        <CardTitle>Detalhes do Report</CardTitle>
                    </CardHeader>
                    <form onSubmit={handleSubmit}>
                        <CardContent className="grid gap-5">
                            <div className="grid gap-2">
                                <Label htmlFor="reportName">Nome do Report</Label>
                                <Input
                                    id="reportName"
                                    required
                                    value={reportName}
                                    onChange={(e) => setReportName(e.target.value)}
                                />
                            </div>
                            <div className="grid gap-2">
                                <Label htmlFor="appId">Aplicação</Label>
                                <Select value={appId} onValueChange={setAppId} disabled={loadingConnection}>
                                    <SelectTrigger id="appId" className="w-full">
                                        <SelectValue placeholder={apps.length > 0 ? "Selecione uma aplicação" : "Nenhuma aplicação encontrada"} />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {apps.map((app) => (
                                            <SelectItem key={app.id} value={String(app.id)}>
                                                {app.name} — {app.qlik_app_id}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>
                            <div className="grid gap-2">
                                <Label htmlFor="extractionTemplate">Arquivo de Template (.json)</Label>
                                <Input
                                    type="file"
                                    id="extractionTemplate"
                                    accept=".json,.txt"
                                    required
                                    onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                                />
                                {/* import.meta.env.BASE_URL respeita o subcaminho de deploy (ex.: /qlik-extractor/) */}
                                <a
                                    href={`${import.meta.env.BASE_URL}template-example.json`}
                                    download
                                    className="text-sm text-primary underline underline-offset-2"
                                >
                                    Baixar modelo de template
                                </a>
                            </div>
                        </CardContent>
                        <CardFooter>
                            <Button type="submit" disabled={submitting || loadingConnection || !appId}>
                                <FileUp />
                                {submitting ? "Criando..." : "Criar Report"}
                            </Button>
                        </CardFooter>
                    </form>
                </Card>
            )}
        </div>
    );
}
