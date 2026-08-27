/**
 * Allowlist de destinos (schema.table) autorizados a receber dados persistidos
 * por um Report. Fail-closed: sem configuração explícita, nenhum destino é
 * permitido. Configurada via env var `ALLOWED_DESTINATIONS` (lista separada
 * por vírgula de `schema.table`), pois o produto ainda não tem uma tela de
 * administração para isso — ver PENDÊNCIAS em correio.md ("tabela fixa ou
 * configurável no MVP").
 */
export function parseAllowedDestinations(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
  );
}

export function isDestinationAllowed(allowlist: Set<string>, schema: string, table: string): boolean {
  return allowlist.has(`${schema}.${table}`);
}
