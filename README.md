# Qlik Extractor

Projeto isolado para extrair metadados e snapshots JSON do Qlik Sense.

## Portas

- API: `127.0.0.1:8200`
- Web: `127.0.0.1:3200`
- PostgreSQL: somente interno à rede Docker `qlik-extractor-network`

## Diretórios persistentes

- Certificados Qlik: `/opt/qlik-extractor/certs`
- Saída JSON: `/opt/qlik-extractor/output`

O container da API monta certificados em `/app/certs` como somente leitura.
