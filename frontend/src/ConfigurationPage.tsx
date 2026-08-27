import { PlugZap, Save, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/PageHeader";
import {
  addApp,
  createConnection,
  listAppsByConnection,
  listConnections,
  removeApp,
  testConnection,
  updateConnection,
  type AppSummary,
  type ConnectionInput,
  type ConnectionSummary
} from "./api";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function ConfigurationPage() {
  const [connection, setConnection] = useState<ConnectionSummary | null>(null);
  const [apps, setApps] = useState<AppSummary[]>([]);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [newAppId, setNewAppId] = useState("");
  const [addingApp, setAddingApp] = useState(false);

  async function refresh() {
    const connections = await listConnections();
    const current = connections[0] ?? null;
    setConnection(current);
    setApps(current ? await listAppsByConnection(current.id) : []);
  }

  useEffect(() => {
    refresh().catch((error) => toast.error(error instanceof Error ? error.message : "Falha ao carregar configuração."));
  }, []);

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    const formData = new FormData(event.currentTarget);
    const host = String(formData.get("host") ?? "");

    const input: ConnectionInput = {
      name: String(formData.get("name") ?? ""),
      connection_type: "qlik_local",
      host,
      port: Number(formData.get("port") ?? 4747),
      cert_path: String(formData.get("cert_path") ?? ""),
      virtual_proxy: String(formData.get("virtual_proxy") ?? "") || null,
      server_name: String(formData.get("server_name") ?? "") || host,
      user_directory: String(formData.get("user_directory") ?? "") || "INTERNAL",
      user_id: String(formData.get("user_id") ?? "")
    };

    try {
      const saved = connection ? await updateConnection(connection.id, input) : await createConnection(input);
      setConnection(saved);
      toast.success("Configuração salva.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao salvar configuração.");
    } finally {
      setSaving(false);
    }
  }

  async function handleTest() {
    if (!connection) {
      toast.error("Salve a configuração antes de testar a conexão.");
      return;
    }
    setTesting(true);
    try {
      const result = await testConnection(connection.id);
      const text = result.message ?? result.error ?? "Falha ao testar conexão.";
      if (result.ok) toast.success(text);
      else toast.error(text);
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao testar conexão.");
    } finally {
      setTesting(false);
    }
  }

  async function handleAddApp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!connection) {
      toast.error("Salve a configuração do servidor antes de adicionar aplicações.");
      return;
    }
    const trimmed = newAppId.trim();
    if (!trimmed) {
      toast.error("Informe o Application ID.");
      return;
    }
    if (!UUID_PATTERN.test(trimmed)) {
      toast.error("Application ID inválido — deve ser um UUID.");
      return;
    }
    setAddingApp(true);
    try {
      await addApp(connection.id, trimmed);
      setNewAppId("");
      setApps(await listAppsByConnection(connection.id));
      toast.success("Aplicação adicionada.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível localizar ou abrir esta aplicação no Qlik Sense.");
    } finally {
      setAddingApp(false);
    }
  }

  async function handleRemoveApp(app: AppSummary) {
    if (!window.confirm("Deseja remover esta aplicação da configuração?")) return;
    try {
      const result = await removeApp(app.id);
      toast.success(result.message);
      if (connection) setApps(await listAppsByConnection(connection.id));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao remover aplicação.");
    }
  }

  return (
    <div>
      <PageHeader title="Configurações" subtitle="Servidor Qlik Sense e aplicações usadas pelo Extrator." />

      <div className="grid gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Configuração do Qlik Sense</CardTitle>
          </CardHeader>
          <form onSubmit={handleSave}>
            <CardContent className="grid max-w-xl gap-5">
              <div className="grid gap-2">
                <Label htmlFor="conn-name">Nome</Label>
                <Input id="conn-name" name="name" required defaultValue={connection?.name} placeholder="bi2.gruposolar.com.br" />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="conn-host">Endereço do servidor</Label>
                <Input id="conn-host" name="host" required defaultValue={connection?.host} placeholder="bi2.gruposolar.com.br" />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="conn-port">Porta</Label>
                <Input id="conn-port" name="port" type="number" min={1} max={65535} required defaultValue={connection?.port ?? 4747} />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="conn-cert-path">Caminho dos certificados</Label>
                <Input id="conn-cert-path" name="cert_path" required defaultValue={connection?.cert_path} placeholder="/app/certs" />
              </div>

              <details className="group rounded-lg border p-3">
                <summary className="cursor-pointer text-sm font-medium select-none">Configurações avançadas</summary>
                <div className="mt-4 grid gap-5">
                  <div className="grid gap-2">
                    <Label htmlFor="conn-virtual-proxy">Virtual proxy</Label>
                    <Input id="conn-virtual-proxy" name="virtual_proxy" defaultValue={connection?.virtual_proxy ?? ""} />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="conn-server-name">Server name (SNI)</Label>
                    <Input id="conn-server-name" name="server_name" defaultValue={connection?.server_name} placeholder="Padrão: mesmo valor do endereço" />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="conn-user-directory">User directory</Label>
                    <Input id="conn-user-directory" name="user_directory" defaultValue={connection?.user_directory ?? "INTERNAL"} />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="conn-user-id">User ID</Label>
                    <Input id="conn-user-id" name="user_id" defaultValue={connection?.user_id} />
                  </div>
                </div>
              </details>

              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" onClick={handleTest} disabled={testing || !connection}>
                  <PlugZap />
                  {testing ? "Testando..." : "Testar conexão"}
                </Button>
                <Button type="submit" disabled={saving}>
                  <Save />
                  {saving ? "Salvando..." : "Salvar"}
                </Button>
              </div>

              {connection?.last_test_status ? (
                <p className="text-xs text-muted-foreground">
                  Último teste: {connection.last_test_status === "success" ? "sucesso" : "falha"}
                  {connection.last_tested_at ? ` em ${new Date(connection.last_tested_at).toLocaleString("pt-BR")}` : ""}
                </p>
              ) : null}
            </CardContent>
          </form>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Aplicações</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <form className="flex max-w-md gap-2" onSubmit={handleAddApp}>
              <Input value={newAppId} onChange={(e) => setNewAppId(e.target.value)} placeholder="ID da aplicação" disabled={addingApp} />
              <Button type="submit" disabled={addingApp}>
                {addingApp ? "Adicionando..." : "Adicionar"}
              </Button>
            </form>

            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>ID da aplicação</TableHead>
                  <TableHead>Nome</TableHead>
                  <TableHead className="text-right">Ação</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {apps.map((app) => (
                  <TableRow key={app.id}>
                    <TableCell className="font-mono text-xs">{app.qlik_app_id}</TableCell>
                    <TableCell>{app.name || "—"}</TableCell>
                    <TableCell className="text-right">
                      <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => handleRemoveApp(app)}>
                        <Trash2 />
                        Remover
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {apps.length === 0 ? <p className="py-2 text-center text-sm text-muted-foreground">Nenhuma aplicação cadastrada ainda.</p> : null}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
