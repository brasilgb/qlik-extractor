import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Modal } from "./Modal";
import {
  getCatalogApplicationValues,
  getCatalogDimensions,
  getCatalogFields,
  getCatalogMeasures,
  previewExpression,
  updateReportTag,
  type CatalogApplicationValue,
  type CatalogDimension,
  type CatalogField,
  type CatalogMeasure,
  type MeasureFormat,
  type ReportTag,
  type TagSourceType,
  type UpdateTagInput
} from "./api";

const SOURCE_TYPE_LABELS: Record<TagSourceType, string> = {
  application: "Aplicação",
  field: "Campo",
  dimension: "Dimensão",
  measure: "Medida",
  expression: "Expressão"
};

interface EditTagModalProps {
  reportId: number;
  appId: number;
  tag: ReportTag;
  allowExpressionTags: boolean;
  /** Grupo da Tag salva mais recentemente neste Report — usado para sugerir
   *  o mesmo grupo em Tags novas, já que várias Tags seguidas costumam
   *  pertencer ao mesmo grupo (ex.: todas as colunas de "FILIAIS"). */
  suggestedGroupName?: string;
  onClose: () => void;
  onSaved: (updated: ReportTag) => void;
}

type CatalogItem =
  | { kind: "application"; item: CatalogApplicationValue }
  | { kind: "field"; item: CatalogField }
  | { kind: "dimension"; item: CatalogDimension }
  | { kind: "measure"; item: CatalogMeasure };

function catalogItemId(item: CatalogItem): string {
  if (item.kind === "application" || item.kind === "field") return item.item.id;
  return item.item.qLibraryId;
}

function catalogItemLabel(item: CatalogItem): string {
  if (item.kind === "application") return item.item.label;
  if (item.kind === "field") return item.item.name;
  return item.item.title;
}

/** Select pesquisável simples (sem lib) — filtra em memória, mostra loading/erro. */
function SearchableSelect({
  items,
  loading,
  error,
  selectedId,
  initialQuery,
  onSelect
}: {
  items: CatalogItem[];
  loading: boolean;
  error: string;
  selectedId: string;
  /** Pré-preenche a busca com o rótulo já selecionado (edição de uma Tag já
   *  ligada) — sem isso, a lista abre inteira e a opção marcada fica
   *  perdida no meio do scroll. */
  initialQuery?: string;
  onSelect: (item: CatalogItem) => void;
}) {
  const [query, setQuery] = useState(initialQuery ?? "");
  const filtered = useMemo(
    () => items.filter((item) => catalogItemLabel(item).toLowerCase().includes(query.toLowerCase())),
    [items, query]
  );

  return (
    <div className="grid gap-2">
      <Input placeholder="Buscar..." value={query} onChange={(e) => setQuery(e.target.value)} disabled={loading} />
      {loading ? <p className="text-xs text-muted-foreground">Carregando...</p> : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {!loading && !error ? (
        <ul className="searchable-select-list max-h-48 overflow-y-auto rounded-lg border">
          {filtered.length === 0 ? <li className="p-3 text-sm text-muted-foreground">Nenhum resultado.</li> : null}
          {filtered.map((item) => {
            const id = catalogItemId(item);
            return (
              <li key={id} className="border-b last:border-b-0">
                <button
                  type="button"
                  className={cn(
                    "w-full px-3 py-2 text-left text-sm hover:bg-accent",
                    id === selectedId && "bg-accent font-medium"
                  )}
                  onClick={() => onSelect(item)}
                >
                  {catalogItemLabel(item)}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

export function EditTagModal({ reportId, appId, tag, allowExpressionTags, suggestedGroupName, onClose, onSaved }: EditTagModalProps) {
  const [sourceType, setSourceType] = useState<TagSourceType | "">(tag.source_type ?? "");
  const [selectedId, setSelectedId] = useState<string>(tag.source_type === "application" ? tag.source_id ?? "" : "");
  const [selectedLibraryId, setSelectedLibraryId] = useState<string>(tag.source_library_id ?? "");
  const [selectedLabel, setSelectedLabel] = useState<string>(tag.source_label ?? "");
  const [expression, setExpression] = useState<string>(tag.source_expression ?? "");
  const [format, setFormat] = useState<MeasureFormat | undefined>(tag.source_format ?? undefined);
  const [sortOrder, setSortOrder] = useState<string>(tag.sort_order != null ? String(tag.sort_order) : "");
  // Tag ainda sem grupo próprio: sugere o último grupo usado neste Report,
  // em vez de começar em branco.
  const [groupName, setGroupName] = useState<string>(tag.group_name ?? suggestedGroupName ?? "");

  // correio.md §18: Tags dentro de um array do template ("[*]" no caminho)
  // precisam de Grupo para formar as linhas do array repetível — sem grupo,
  // o Report não valida (ver POST /api/reports/:id/tags/validate). Tags fora
  // de array são valores escalares e não usam grupo.
  const groupRequired = tag.first_json_path.includes("[*]");

  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");

  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewResult, setPreviewResult] = useState<string>("");
  const [previewError, setPreviewError] = useState("");

  const [saving, setSaving] = useState(false);

  // Carrega a lista correspondente sempre que o Tipo da origem muda — não
  // limpa a seleção na carga inicial (edição de uma Tag já ligada).
  useEffect(() => {
    let cancelled = false;
    if (!sourceType || sourceType === "expression") {
      setCatalogItems([]);
      return;
    }
    setCatalogLoading(true);
    setCatalogError("");

    const load =
      sourceType === "application"
        ? getCatalogApplicationValues(appId).then((items) => items.map((item): CatalogItem => ({ kind: "application", item })))
        : sourceType === "field"
          ? getCatalogFields(appId).then((items) => items.map((item): CatalogItem => ({ kind: "field", item })))
          : sourceType === "dimension"
            ? getCatalogDimensions(appId).then((items) => items.map((item): CatalogItem => ({ kind: "dimension", item })))
            : getCatalogMeasures(appId).then((items) => items.map((item): CatalogItem => ({ kind: "measure", item })));

    load
      .then((items) => {
        if (!cancelled) setCatalogItems(items);
      })
      .catch((error) => {
        if (!cancelled) setCatalogError(error instanceof Error ? error.message : "Falha ao carregar catálogo.");
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [sourceType, appId]);

  function handleSourceTypeChange(next: TagSourceType) {
    if (next === sourceType) return;
    setSourceType(next);
    // Trocar o tipo limpa a origem anterior (correio.md §21).
    setSelectedId("");
    setSelectedLibraryId("");
    setSelectedLabel("");
    setExpression("");
    setFormat(undefined);
    setPreviewResult("");
    setPreviewError("");
  }

  function handleSelectCatalogItem(item: CatalogItem) {
    if (item.kind === "application" || item.kind === "field") {
      setSelectedId(catalogItemId(item));
    } else {
      setSelectedLibraryId(catalogItemId(item));
    }
    setSelectedLabel(catalogItemLabel(item));
  }

  async function handlePreviewExpression() {
    setPreviewBusy(true);
    setPreviewError("");
    setPreviewResult("");
    try {
      const result = await previewExpression(reportId, tag.id, expression);
      setPreviewResult(result.qText ?? String(result.qNum ?? ""));
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : "Falha ao avaliar a expressão.");
    } finally {
      setPreviewBusy(false);
    }
  }

  async function handleConfirm() {
    if (!sourceType) {
      toast.error("Selecione o Tipo da origem.");
      return;
    }
    setSaving(true);

    const sortOrderValue = sortOrder.trim() ? Number(sortOrder) : null;
    // Grupo só faz sentido dentro de um array do template — força null fora
    // desse caso mesmo que o estado ainda carregue um valor antigo.
    const groupNameValue = groupRequired ? groupName.trim() || null : null;

    if (groupRequired && !groupNameValue) {
      setSaving(false);
      toast.error("Informe o Grupo — obrigatório para Tags dentro de um array.");
      return;
    }

    let input: UpdateTagInput;
    if (sourceType === "application") {
      if (!selectedId) {
        setSaving(false);
        toast.error("Selecione uma origem.");
        return;
      }
      input = { sourceType: "application", sourceId: selectedId, sortOrder: sortOrderValue, groupName: groupNameValue };
    } else if (sourceType === "field") {
      if (!selectedId) {
        setSaving(false);
        toast.error("Selecione um campo.");
        return;
      }
      input = { sourceType: "field", sourceId: selectedId, sortOrder: sortOrderValue, groupName: groupNameValue };
    } else if (sourceType === "dimension") {
      if (!selectedLibraryId) {
        setSaving(false);
        toast.error("Selecione uma dimensão mestre.");
        return;
      }
      input = { sourceType: "dimension", sourceLibraryId: selectedLibraryId, sortOrder: sortOrderValue, groupName: groupNameValue };
    } else if (sourceType === "measure") {
      if (!selectedLibraryId) {
        setSaving(false);
        toast.error("Selecione uma medida mestre.");
        return;
      }
      input = { sourceType: "measure", sourceLibraryId: selectedLibraryId, format, sortOrder: sortOrderValue, groupName: groupNameValue };
    } else {
      if (!expression.trim()) {
        setSaving(false);
        toast.error("Informe a expressão.");
        return;
      }
      input = { sourceType: "expression", sourceExpression: expression.trim(), sortOrder: sortOrderValue, groupName: groupNameValue };
    }

    try {
      const updated = await updateReportTag(reportId, tag.id, input);
      onSaved(updated);
      toast.success(`Tag ${tag.tag} atualizada.`);
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao salvar a ligação.");
    } finally {
      setSaving(false);
    }
  }

  const selectedIdForList = sourceType === "application" || sourceType === "field" ? selectedId : selectedLibraryId;

  return (
    <Modal title={`Editar Tag ${tag.tag}`} onClose={onClose}>
      <div className="grid gap-5">
        <div className="grid gap-2">
          <Label htmlFor="tag-source-type">Tipo da origem</Label>
          <NativeSelect
            id="tag-source-type"
            value={sourceType}
            onChange={(e) => handleSourceTypeChange(e.target.value as TagSourceType)}
          >
            <option value="" disabled>
              Selecione...
            </option>
            {(Object.keys(SOURCE_TYPE_LABELS) as TagSourceType[])
              .filter((type) => type !== "expression" || allowExpressionTags)
              .map((type) => (
                <option key={type} value={type}>
                  {SOURCE_TYPE_LABELS[type]}
                </option>
              ))}
          </NativeSelect>
        </div>

        {sourceType && sourceType !== "expression" ? (
          <div className="grid gap-2">
            <Label>Origem</Label>
            {selectedLabel ? <p className="text-xs text-muted-foreground">Selecionado: {selectedLabel}</p> : null}
            <SearchableSelect
              items={catalogItems}
              loading={catalogLoading}
              error={catalogError}
              selectedId={selectedIdForList}
              initialQuery={tag.source_label ?? ""}
              onSelect={handleSelectCatalogItem}
            />
          </div>
        ) : null}

        {sourceType === "measure" ? (
          <div className="grid gap-2">
            <Label htmlFor="tag-format">Formato</Label>
            <NativeSelect
              id="tag-format"
              value={format?.type ?? ""}
              onChange={(e) => {
                const type = e.target.value as MeasureFormat["type"] | "";
                setFormat(type ? { type } : undefined);
              }}
            >
              <option value="">Manter formato da medida</option>
              <option value="currency">Moeda</option>
              <option value="percentage">Percentual</option>
              <option value="number">Número</option>
            </NativeSelect>
            {format?.type === "percentage" ? (
              <NativeSelect value={format.scale ?? ""} onChange={(e) => setFormat({ ...format, scale: e.target.value as MeasureFormat["scale"] })}>
                <option value="" disabled>
                  Escala...
                </option>
                <option value="fraction">Fração (0-1)</option>
                <option value="percent">Percentual (0-100)</option>
              </NativeSelect>
            ) : null}
          </div>
        ) : null}

        {sourceType === "expression" ? (
          <div className="grid gap-2">
            <Label>Origem (expressão Qlik)</Label>
            <p className="text-xs text-muted-foreground">Prefira uma medida mestre do Qlik quando ela estiver disponível.</p>
            <Textarea
              rows={4}
              className="font-mono text-sm"
              value={expression}
              onChange={(e) => setExpression(e.target.value)}
              placeholder="=Sum({$<[Transação NF]={V,D}>}[Valor Total Item NF Calculado])"
            />
            <Button type="button" variant="outline" size="sm" onClick={handlePreviewExpression} disabled={previewBusy || !expression.trim()}>
              {previewBusy ? "Validando..." : "Validar prévia no Qlik"}
            </Button>
            {previewResult ? <p className="text-sm text-emerald-700 dark:text-emerald-400">Resultado da prévia: {previewResult}</p> : null}
            {previewError ? <p className="text-sm text-destructive">{previewError}</p> : null}
          </div>
        ) : null}

        <div className="grid gap-2">
          <Label htmlFor="tag-sort-order">Ordem</Label>
          <Input id="tag-sort-order" type="number" min={0} value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} placeholder="Opcional" />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="tag-group-name">
            Grupo{groupRequired ? <span className="text-destructive"> *</span> : null}
          </Label>
          <Input
            id="tag-group-name"
            value={groupRequired ? groupName : ""}
            onChange={(e) => setGroupName(e.target.value)}
            placeholder="Ex.: FILIAIS"
            aria-required={groupRequired}
            disabled={!groupRequired}
          />
          {groupRequired ? (
            <p className="text-xs text-muted-foreground">Obrigatório — esta Tag está dentro de um array do template.</p>
          ) : (
            <p className="text-xs text-muted-foreground">
              Não se aplica — Grupo só existe para repetir linhas dentro de um array do template, e esta Tag não está dentro de um.
            </p>
          )}
        </div>
      </div>

      <DialogFooter className="mt-6">
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
          Cancelar
        </Button>
        <Button type="button" onClick={handleConfirm} disabled={saving}>
          Confirmar
        </Button>
      </DialogFooter>
    </Modal>
  );
}
