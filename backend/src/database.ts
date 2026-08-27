import { Pool, types, type QueryResultRow } from "pg";
import { z } from "zod";

// Por padrão, o driver `pg` devolve colunas bigint/bigserial (OID 20) como
// string, porque um int8 pode exceder Number.MAX_SAFE_INTEGER. Os IDs deste
// app são sequenciais e nunca chegam perto desse limite, então convertemos
// para number aqui — sem isso, comparações como `app.connection_id !== reportData.connection_id`
// (número vindo do corpo da requisição, coagido por Zod) sempre dão falso-positivo de mismatch,
// mesmo quando os IDs batem.
types.setTypeParser(20, (value: string) => parseInt(value, 10));

export const runStatusValues = ["running", "success", "error", "completed_with_rejections"] as const;
export const runStatusSchema = z.enum(runStatusValues);
export enum RunStatus {
  SUCCESS = "success",
  ERROR = "error",
  COMPLETED_WITH_REJECTIONS = "completed_with_rejections"
}

// Interface mínima do resultado de query — apenas o que o app usa
// (`rows` e opcionalmente `rowCount`). Evita depender do `QueryResult<T>`
// completo do `pg`, que exige `command`/`oid`/`fields` também nos mocks
// usados pelos testes.
export interface DbQueryResult<T extends QueryResultRow = QueryResultRow> {
  rows: T[];
  rowCount?: number | null;
}

export interface DbClient {
  query<T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<DbQueryResult<T>>;
}

export interface Database {
  query: DbClient["query"];
  transaction<T>(run: (client: DbClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function createDatabase(databaseUrl: string): Database {
  const pool = new Pool({ connectionString: databaseUrl });

  return {
    query: (sql, params) => pool.query(sql, params),
    transaction: async (run) => {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const result = await run(client);
        await client.query("commit");
        return result;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end()
  };
}

export async function migrate(database: Database): Promise<void> {
  await database.query(`
    create table if not exists extraction_runs (
      id bigserial primary key,
      job_id bigint, -- Pode ser nulo para execuções manuais/antigas
      app_id text not null,
      kind text not null,
      status text not null,
      output_file text,
      error_message text,
      row_count integer,
      created_at timestamptz not null default now()
    )
  `);

  // A definição completa de `jobs` (Job = configuração operacional de um
  // Report — correio.md módulo 2) fica mais abaixo, depois que `reports` já
  // existe (job.report_id referencia reports(id)). O `create table if not
  // exists` original de 3 colunas foi removido daqui; instalações antigas
  // que já criaram essa tabela reduzida são complementadas pelo bloco
  // aditivo mais abaixo.

  await database.query(`
      create table if not exists connections (
        id bigserial primary key,
        name text not null,
        connection_type text not null default 'qlik_local',
        host text not null,
        port integer not null default 4747,
        virtual_proxy text,
        cert_path text not null,
        key_path text,
        ca_path text,
        server_name text not null,
        user_directory text not null,
        user_id text not null,
        enabled boolean not null default true,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(),

        constraint connections_name_key unique (name),
        constraint connections_type_check
          check (connection_type in ('qlik_local', 'qlik_cloud')),
        constraint connections_port_check
          check (port between 1 and 65535)
      );
  `);

  await database.query(`
      create table if not exists apps (
        id bigserial primary key,
        connection_id bigint not null,
        qlik_app_id text not null,
        name text not null,
        enabled boolean not null default true,
        catalog_hash text,
        catalog_synced_at timestamptz,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(),

        constraint apps_connection_fk
          foreign key (connection_id)
          references connections(id)
          on update cascade
          on delete restrict,

        constraint apps_connection_qlik_app_key
          unique (connection_id, qlik_app_id)
      );
  `);

  await database.query(`
    create index if not exists apps_connection_id_idx
      on apps(connection_id);
  `);

  // Migração da tabela extraction_runs para adicionar a referência a `apps`
  // (precisa rodar depois que a tabela `apps` já existe, pois adiciona uma FK para ela).
  await database.transaction(async (client) => {
    // 1. Renomeia a antiga coluna `app_id` (texto) para `qlik_app_id` se ela existir
    // (o Postgres não suporta `rename column if exists`, então o guard é feito via information_schema)
    await client.query(`
      do $$
      begin
        if exists (
          select 1 from information_schema.columns
          where table_name = 'extraction_runs' and column_name = 'app_id'
        ) and not exists (
          select 1 from information_schema.columns
          where table_name = 'extraction_runs' and column_name = 'qlik_app_id'
        ) then
          alter table extraction_runs rename column app_id to qlik_app_id;
        end if;
      end $$;
    `);

    // 2. Adiciona a nova coluna `app_id` (bigint) se ela não existir
    await client.query(`
      alter table if exists extraction_runs
      add column if not exists app_id bigint references apps(id) on delete set null;
    `);

    // 3. Garante que a coluna qlik_app_id (antiga app_id) exista, caso a tabela seja nova
    await client.query(`
      alter table if exists extraction_runs
      add column if not exists qlik_app_id text;
    `);
  });

  await database.query(`
    create index if not exists extraction_runs_app_id_idx
      on extraction_runs(app_id);
  `);

  await database.query(`
      create table if not exists reports (
        id bigserial primary key,
      name text not null unique,
        slug text not null,
        description text,
        connection_id bigint not null,
        app_id bigint not null,
        default_page_size integer,
        retain_raw_json boolean not null default false,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(),

        constraint reports_slug_key unique (slug),

        constraint reports_connection_fk
          foreign key (connection_id)
          references connections(id)
          on update cascade
          on delete restrict,

        constraint reports_app_fk
          foreign key (app_id)
          references apps(id)
          on update cascade
          on delete restrict
      );
  `);

  await database.query(`
      create table if not exists report_template_versions (
        id bigserial primary key,
        report_id bigint not null,
        version integer not null,
        template_name text not null,
        original_file_name text not null,
        original_json jsonb not null,
        sha256 text not null,
        created_at timestamptz not null default now(),

        constraint report_template_versions_report_fk
          foreign key (report_id)
          references reports(id)
          on update cascade
          on delete cascade,

        constraint report_template_versions_report_version_key
          unique (report_id, version)
      );
  `);

  await database.query(`
    create index if not exists report_template_versions_report_id_idx
      on report_template_versions(report_id);
  `);

  // Migração aditiva de `reports`: status do wizard, versão ativa, autoria e publicação.
  await database.transaction(async (client) => {
    await client.query(`
      alter table if exists reports
      add column if not exists status text not null default 'draft';
    `);
    await client.query(`
      do $$
      begin
        if not exists (
          select 1 from pg_constraint where conname = 'reports_status_check'
        ) then
          alter table reports add constraint reports_status_check
            check (status in ('draft', 'mapping', 'valid', 'published', 'disabled'));
        end if;
      end $$;
    `);
    await client.query(`
      alter table if exists reports
      add column if not exists active_template_version_id bigint;
    `);
    await client.query(`
      do $$
      begin
        if not exists (
          select 1 from pg_constraint where conname = 'reports_active_template_version_fk'
        ) then
          alter table reports add constraint reports_active_template_version_fk
            foreign key (active_template_version_id)
            references report_template_versions(id)
            on delete set null;
        end if;
      end $$;
    `);
    await client.query(`
      alter table if exists reports
      add column if not exists created_by text;
    `);
    await client.query(`
      alter table if exists reports
      add column if not exists published_at timestamptz;
    `);
  });

  // Migração aditiva de `report_template_versions`: versão do schema canônico,
  // JSON canonicalizado, erros de validação e marcação de template legado.
  await database.transaction(async (client) => {
    await client.query(`
      alter table if exists report_template_versions
      add column if not exists schema_version integer not null default 1;
    `);
    await client.query(`
      alter table if exists report_template_versions
      add column if not exists canonical_json jsonb;
    `);
    await client.query(`
      alter table if exists report_template_versions
      add column if not exists validation_errors jsonb;
    `);
    await client.query(`
      alter table if exists report_template_versions
      add column if not exists is_legacy boolean not null default false;
    `);
  });

  // Migração aditiva de `connections`: resultado do último teste de conexão real.
  await database.transaction(async (client) => {
    await client.query(`
      alter table if exists connections
      add column if not exists last_test_status text;
    `);
    await client.query(`
      alter table if exists connections
      add column if not exists last_tested_at timestamptz;
    `);
  });

  // Tags do Report (correio.md): marcadores #tag detectados no template,
  // ligados a uma fonte real do Qlik. Uma linha por versão de template —
  // versões antigas nunca são alteradas quando uma nova é enviada.
  await database.query(`
    create table if not exists report_tags (
      id bigserial primary key,
      template_version_id bigint not null,
      tag text not null,
      occurrence_count integer not null default 1,
      first_json_path text not null,
      template_order integer not null default 0,
      source_type text,
      source_id text,
      source_label text,
      source_library_id text,
      source_expression text,
      source_format jsonb,
      sort_order integer,
      group_name text,
      status text not null default 'pending',
      updated_by text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),

      constraint report_tags_template_version_fk
        foreign key (template_version_id)
        references report_template_versions(id)
        on delete cascade,

      constraint report_tags_template_version_tag_key
        unique (template_version_id, tag),

      constraint report_tags_source_type_check
        check (source_type is null or source_type in ('application', 'field', 'dimension', 'measure', 'expression')),

      constraint report_tags_status_check
        check (status in ('pending', 'configured', 'invalid', 'stale'))
    );
  `);

  await database.query(`
    create index if not exists report_tags_template_version_id_idx
      on report_tags(template_version_id);
  `);

  await database.query(`
    create table if not exists report_tag_occurrences (
      id bigserial primary key,
      report_tag_id bigint not null,
      json_path text not null,
      occurrence_index integer not null,

      constraint report_tag_occurrences_tag_fk
        foreign key (report_tag_id)
        references report_tags(id)
        on delete cascade
    );
  `);

  await database.query(`
    create index if not exists report_tag_occurrences_tag_id_idx
      on report_tag_occurrences(report_tag_id);
  `);

  // ---------------------------------------------------------------------
  // Jobs, Tasks e Histórico de Execuções (correio.md: hierarquia
  // Connection → Application → Report → Job → Task → Execution).
  // ---------------------------------------------------------------------

  await database.query(`
    create table if not exists jobs (
      id bigserial primary key,
      name text not null,
      description text,
      report_id bigint not null,
      status text not null default 'active',
      destination_type text not null default 'file',
      output_filename_mode text not null default 'default',
      output_filename text,
      output_directory text,
      protect_output_file boolean not null default false,
      key_event_check_expression text,
      pg_schema text,
      pg_table text,
      pg_persist_strategy text,
      pg_upsert_keys text[],
      pg_batch_size integer not null default 500,
      max_retries integer not null default 0,
      retry_interval_ms integer not null default 0,
      timeout_ms integer not null default 120000,
      concurrency_policy text not null default 'reject',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),

      constraint jobs_report_fk
        foreign key (report_id)
        references reports(id)
        on delete restrict,

      constraint jobs_status_check
        check (status in ('active', 'inactive')),

      constraint jobs_destination_type_check
        check (destination_type in ('file', 'postgres', 'file_and_postgres')),

      constraint jobs_output_filename_mode_check
        check (output_filename_mode in ('default', 'custom')),

      constraint jobs_pg_persist_strategy_check
        check (pg_persist_strategy is null or pg_persist_strategy in ('append', 'replace', 'upsert')),

      constraint jobs_concurrency_policy_check
        check (concurrency_policy in ('reject', 'queue', 'allow'))
    );
  `);

  // Complementa instalações que ainda têm a tabela `jobs` antiga (3 colunas,
  // sem report_id) — todas as colunas novas são adicionadas sem valor
  // obrigatório porque a tabela nunca teve uso real (nenhuma linha
  // populada em produção até aqui).
  await database.transaction(async (client) => {
    const jobColumns: Array<[string, string]> = [
      ["name", "text"],
      ["description", "text"],
      ["report_id", "bigint"],
      ["status", "text not null default 'active'"],
      ["destination_type", "text not null default 'file'"],
      ["output_filename_mode", "text not null default 'default'"],
      ["output_filename", "text"],
      ["output_directory", "text"],
      ["protect_output_file", "boolean not null default false"],
      ["key_event_check_expression", "text"],
      ["pg_schema", "text"],
      ["pg_table", "text"],
      ["pg_persist_strategy", "text"],
      ["pg_upsert_keys", "text[]"],
      ["pg_batch_size", "integer not null default 500"],
      ["max_retries", "integer not null default 0"],
      ["retry_interval_ms", "integer not null default 0"],
      ["timeout_ms", "integer not null default 120000"],
      ["concurrency_policy", "text not null default 'reject'"],
      ["updated_at", "timestamptz not null default now()"]
    ];
    for (const [column, definition] of jobColumns) {
      await client.query(`alter table if exists jobs add column if not exists ${column} ${definition};`);
    }
    // A tabela `jobs` antiga (3 colunas) tinha `template_name text not null` —
    // esse campo não faz parte do novo esquema e nunca é preenchido pelo
    // `createJob`; remove a restrição quando a coluna ainda existir (guard
    // via information_schema, já que o Postgres não tem "drop not null if exists").
    await client.query(`
      do $$
      begin
        if exists (
          select 1 from information_schema.columns
          where table_name = 'jobs' and column_name = 'template_name' and is_nullable = 'NO'
        ) then
          alter table jobs alter column template_name drop not null;
        end if;
      end $$;
    `);
  });

  await database.query(`
    create index if not exists jobs_report_id_idx
      on jobs(report_id);
  `);

  await database.query(`
    create table if not exists job_parameters (
      id bigserial primary key,
      job_id bigint not null,
      field_name text not null,
      value_mode text not null,
      fixed_value text,
      computed_kind text,
      sort_order integer not null default 0,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),

      constraint job_parameters_job_fk
        foreign key (job_id)
        references jobs(id)
        on delete cascade,

      constraint job_parameters_value_mode_check
        check (value_mode in ('fixed', 'manual', 'computed')),

      constraint job_parameters_computed_kind_check
        check (computed_kind is null or computed_kind in (
          'current_date', 'previous_day', 'first_day_of_month', 'last_day_of_month', 'previous_month'
        ))
    );
  `);

  await database.query(`
    create index if not exists job_parameters_job_id_idx
      on job_parameters(job_id);
  `);

  await database.query(`
    create table if not exists tasks (
      id bigserial primary key,
      name text not null,
      description text,
      status text not null default 'active',
      trigger_type text not null default 'manual',
      timezone text not null default 'America/Sao_Paulo',
      starts_at timestamptz,
      ends_at timestamptz,
      interval_seconds integer,
      days_of_week integer[],
      time_of_day time,
      cron_expression text,
      execution_mode text not null default 'sequential',
      failure_policy text not null default 'stop_on_error',
      next_run_at timestamptz,
      last_run_at timestamptz,
      last_run_status text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),

      constraint tasks_status_check
        check (status in ('active', 'paused', 'inactive')),

      constraint tasks_trigger_type_check
        check (trigger_type in ('manual', 'datetime', 'interval', 'daily', 'weekly', 'monthly', 'cron')),

      constraint tasks_execution_mode_check
        check (execution_mode in ('sequential', 'parallel')),

      constraint tasks_failure_policy_check
        check (failure_policy in ('stop_on_error', 'continue_on_error'))
    );
  `);

  await database.query(`
    create index if not exists tasks_next_run_at_idx
      on tasks(next_run_at)
      where status = 'active';
  `);

  // Migração aditiva de `tasks`: disparo "após outra Task" (encadeamento).
  // A Task encadeada não entra no polling do scheduler (next_run_at fica
  // sempre nulo) — ela é disparada por `runTaskExecution` ao final da
  // Task-mãe (ver scheduler.ts).
  await database.transaction(async (client) => {
    await client.query(`
      alter table if exists tasks
      add column if not exists after_task_id bigint;
    `);
    await client.query(`
      do $$
      begin
        if not exists (
          select 1 from pg_constraint where conname = 'tasks_after_task_fk'
        ) then
          alter table tasks add constraint tasks_after_task_fk
            foreign key (after_task_id)
            references tasks(id)
            on delete set null;
        end if;
      end $$;
    `);
    await client.query(`
      alter table if exists tasks
      add column if not exists run_on_parent_failure boolean not null default false;
    `);
    await client.query(`
      alter table if exists tasks
      drop constraint if exists tasks_trigger_type_check;
    `);
    await client.query(`
      alter table if exists tasks
      add constraint tasks_trigger_type_check
        check (trigger_type in ('manual', 'datetime', 'interval', 'daily', 'weekly', 'monthly', 'cron', 'after_task'));
    `);
  });

  await database.query(`
    create index if not exists tasks_after_task_id_idx
      on tasks(after_task_id)
      where status = 'active';
  `);

  await database.query(`
    create table if not exists task_jobs (
      id bigserial primary key,
      task_id bigint not null,
      job_id bigint not null,
      sort_order integer not null default 0,

      constraint task_jobs_task_fk
        foreign key (task_id)
        references tasks(id)
        on delete cascade,

      constraint task_jobs_job_fk
        foreign key (job_id)
        references jobs(id)
        on delete restrict,

      constraint task_jobs_task_job_key
        unique (task_id, job_id)
    );
  `);

  await database.query(`
    create index if not exists task_jobs_task_id_idx
      on task_jobs(task_id);
  `);

  await database.query(`
    create table if not exists task_executions (
      id bigserial primary key,
      task_id bigint not null,
      trigger_type text not null,
      scheduled_at timestamptz,
      started_at timestamptz,
      finished_at timestamptz,
      status text not null default 'pending',
      total_jobs integer not null default 0,
      completed_jobs integer not null default 0,
      failed_jobs integer not null default 0,
      message text,
      created_at timestamptz not null default now(),

      constraint task_executions_task_fk
        foreign key (task_id)
        references tasks(id)
        on delete cascade,

      constraint task_executions_trigger_type_check
        check (trigger_type in ('manual', 'scheduled')),

      constraint task_executions_status_check
        check (status in (
          'pending', 'queued', 'running', 'success', 'partial_success',
          'failed', 'cancelled', 'timeout', 'skipped'
        ))
    );
  `);

  await database.query(`
    create index if not exists task_executions_task_id_idx
      on task_executions(task_id, created_at desc);
  `);

  await database.query(`
    create table if not exists job_executions (
      id bigserial primary key,
      task_execution_id bigint,
      job_id bigint not null,
      report_id bigint not null,
      started_by text,
      trigger_type text not null,
      parameters_resolved jsonb,
      status text not null default 'pending',
      started_at timestamptz,
      finished_at timestamptz,
      rows_read integer,
      rows_transformed integer,
      rows_written integer,
      rows_rejected integer,
      output_file text,
      pg_destination text,
      attempt_number integer not null default 1,
      error_message text,
      result_summary text,
      created_at timestamptz not null default now(),

      constraint job_executions_job_fk
        foreign key (job_id)
        references jobs(id)
        on delete cascade,

      constraint job_executions_report_fk
        foreign key (report_id)
        references reports(id)
        on delete restrict,

      constraint job_executions_trigger_type_check
        check (trigger_type in ('manual', 'scheduled')),

      constraint job_executions_status_check
        check (status in (
          'pending', 'queued', 'running', 'success', 'partial_success',
          'failed', 'cancelled', 'timeout', 'skipped'
        ))
    );
  `);

  // FK para task_executions adicionada depois de a tabela existir — mesma
  // técnica usada para extraction_runs.app_id.
  await database.transaction(async (client) => {
    await client.query(`
      do $$
      begin
        if not exists (
          select 1 from pg_constraint where conname = 'job_executions_task_execution_fk'
        ) then
          alter table job_executions add constraint job_executions_task_execution_fk
            foreign key (task_execution_id)
            references task_executions(id)
            on delete set null;
        end if;
      end $$;
    `);
  });

  await database.query(`
    create index if not exists job_executions_job_id_idx
      on job_executions(job_id, created_at desc);
  `);

  await database.query(`
    create index if not exists job_executions_task_execution_id_idx
      on job_executions(task_execution_id);
  `);

  await database.query(`
    create index if not exists job_executions_running_idx
      on job_executions(job_id)
      where status = 'running';
  `);

  await database.query(`
    create table if not exists job_execution_logs (
      id bigserial primary key,
      job_execution_id bigint not null,
      step text not null,
      level text not null default 'info',
      message text not null,
      details jsonb,
      created_at timestamptz not null default now(),

      constraint job_execution_logs_execution_fk
        foreign key (job_execution_id)
        references job_executions(id)
        on delete cascade,

      constraint job_execution_logs_level_check
        check (level in ('info', 'warning', 'error'))
    );
  `);

  await database.query(`
    create index if not exists job_execution_logs_execution_id_idx
      on job_execution_logs(job_execution_id, created_at asc);
  `);
}

export async function recordRun(
  database: DbClient,
  input: {
    app_id?: number;
    jobId?: number;
    qlikAppId: string;
    kind: "catalog" | "data_extraction"; // Tipos de execução mais específicos
    status: RunStatus;
    outputFile?: string;
    errorMessage?: string;
    rowCount?: number;
  }
): Promise<void> {
  await database.query(
    `insert into extraction_runs (app_id, job_id, qlik_app_id, kind, status, output_file, error_message, row_count)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [input.app_id ?? null, input.jobId ?? null, input.qlikAppId, input.kind, input.status, input.outputFile ?? null, input.errorMessage ?? null, input.rowCount ?? null]
  );
}

export async function listRuns(database: Database): Promise<unknown[]> {
  const result = await database.query(`
    select
      r.id,
      r.kind,
      r.status,
      r.created_at,
      r.row_count,
      json_build_object(
        'id', a.id, -- ID interno do app
        'qlik_app_id', a.qlik_app_id,
        'name', a.name
      ) as app
    from extraction_runs r
    left join apps a on r.app_id = a.id
    order by r.created_at desc, r.id desc
    limit 50
  `);
  return result.rows;
}

export async function getRunById(database: Database, id: number): Promise<unknown | null> {
  const result = await database.query(
    `
      select *
      from extraction_runs
      where id = $1
    `,
    [id]
  );
  return result.rows[0] ?? null;
}

// Formato real de uma linha da tabela `connections` (todas as colunas `not null`
// vêm sempre preenchidas pelo Postgres; as demais são `nullable`, nunca ausentes).
export const connectionSchema = z.object({
  id: z.number(),
  name: z.string().min(1),
  connection_type: z.enum(["qlik_local", "qlik_cloud"]),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  virtual_proxy: z.string().nullable(),
  cert_path: z.string().min(1),
  key_path: z.string().nullable(),
  ca_path: z.string().nullable(),
  server_name: z.string(),
  user_directory: z.string(),
  user_id: z.string(),
  enabled: z.boolean(),
  last_test_status: z.enum(["success", "error"]).nullable(),
  last_tested_at: z.date().nullable(),
  created_at: z.date(),
  updated_at: z.date()
});

export type Connection = z.infer<typeof connectionSchema>;

// Schema de entrada (POST /api/connections): campos avançados são opcionais
// com um default sensato — a tela básica não os exibe (correio.md).
export const createConnectionSchema = z.object({
  name: z.string().min(1, "Nome é obrigatório."),
  connection_type: z.enum(["qlik_local", "qlik_cloud"]).default("qlik_local"),
  host: z.string().min(1, "Endereço do servidor é obrigatório."),
  port: z.number().int().min(1).max(65535).default(4747),
  virtual_proxy: z.string().nullable().optional(),
  cert_path: z.string().min(1, "Caminho dos certificados é obrigatório."),
  key_path: z.string().nullable().optional(),
  ca_path: z.string().nullable().optional(),
  server_name: z.string().optional(),
  user_directory: z.string().default("INTERNAL"),
  user_id: z.string().optional()
});

export type CreateConnection = z.infer<typeof createConnectionSchema>;

export const updateConnectionSchema = createConnectionSchema.partial();
export type UpdateConnection = z.infer<typeof updateConnectionSchema>;

export async function createConnection(database: Database, conn: CreateConnection): Promise<Connection> {
  const result = await database.query<Connection>(
    `
    insert into connections (
      name, connection_type, host, port, virtual_proxy, cert_path, key_path, ca_path,
      server_name, user_directory, user_id
    ) values (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
    ) returning *
  `,
    [
      conn.name,
      conn.connection_type,
      conn.host,
      conn.port,
      conn.virtual_proxy ?? null,
      conn.cert_path,
      conn.key_path ?? null,
      conn.ca_path ?? null,
      // server_name é usado como SNI/hostname na validação TLS (qlik.ts) — sem
      // valor explícito, cai no próprio host.
      conn.server_name ?? conn.host,
      conn.user_directory,
      conn.user_id ?? ""
    ]
  );
  return result.rows[0];
}

export async function listConnections(database: Database): Promise<Connection[]> {
  const result = await database.query<Connection>("select * from connections order by name asc");
  return result.rows;
}

export async function getConnectionById(database: DbClient, id: number): Promise<Connection | null> {
  const result = await database.query<Connection>("select * from connections where id = $1", [id]);
  return result.rows[0] ?? null;
}

/**
 * Atualiza uma conexão existente. Aceita um patch parcial — campos omitidos
 * mantêm o valor atual.
 */
export async function updateConnection(database: Database, id: number, patch: UpdateConnection): Promise<Connection | null> {
  const current = await getConnectionById(database, id);
  if (!current) return null;

  const merged: CreateConnection = {
    name: patch.name ?? current.name,
    connection_type: patch.connection_type ?? current.connection_type,
    host: patch.host ?? current.host,
    port: patch.port ?? current.port,
    virtual_proxy: patch.virtual_proxy !== undefined ? patch.virtual_proxy : current.virtual_proxy,
    cert_path: patch.cert_path ?? current.cert_path,
    key_path: patch.key_path !== undefined ? patch.key_path : current.key_path,
    ca_path: patch.ca_path !== undefined ? patch.ca_path : current.ca_path,
    server_name: patch.server_name ?? current.server_name,
    user_directory: patch.user_directory ?? current.user_directory,
    user_id: patch.user_id ?? current.user_id
  };

  const result = await database.query<Connection>(
    `
    update connections set
      name = $2, connection_type = $3, host = $4, port = $5, virtual_proxy = $6,
      cert_path = $7, key_path = $8, ca_path = $9, server_name = $10,
      user_directory = $11, user_id = $12, updated_at = now()
    where id = $1
    returning *
  `,
    [
      id,
      merged.name,
      merged.connection_type,
      merged.host,
      merged.port,
      merged.virtual_proxy,
      merged.cert_path,
      merged.key_path,
      merged.ca_path,
      merged.server_name,
      merged.user_directory,
      merged.user_id
    ]
  );
  return result.rows[0] ?? null;
}

export async function setConnectionTestResult(
  database: DbClient,
  id: number,
  status: "success" | "error"
): Promise<void> {
  await database.query(
    "update connections set last_test_status = $2, last_tested_at = now() where id = $1",
    [id, status]
  );
}

export const appSchema = z.object({
  id: z.number(),
  connection_id: z.number(),
  qlik_app_id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  catalog_hash: z.string().nullable(),
  catalog_synced_at: z.date().nullable(),
  created_at: z.date(),
  updated_at: z.date()
});

export type App = z.infer<typeof appSchema>;

export async function listAppsByConnection(database: DbClient, connectionId: number): Promise<App[]> {
  const result = await database.query<App>(
    "select * from apps where connection_id = $1 and enabled = true order by name asc",
    [connectionId]
  );
  return result.rows;
}

export async function getAppById(database: DbClient, id: number): Promise<(App & { connection: Connection }) | null> {
  const result = await database.query<App & { connection: Connection }>(`
    select
      a.*,
      row_to_json(c.*) as connection
    from apps a
    join connections c on a.connection_id = c.id
    where a.id = $1
  `, [id]);

  return result.rows[0] ?? null;
}

/**
 * Cadastra manualmente um único aplicativo em uma conexão (fluxo da tela de
 * configuração — o operador informa o Application ID, o backend confirma no
 * Qlik e só então persiste). Lança em caso de duplicidade (constraint
 * unique(connection_id, qlik_app_id)) — o chamador trata o erro.
 */
export async function createApp(
  database: DbClient,
  connectionId: number,
  app: { qlik_app_id: string; name: string }
): Promise<App> {
  const result = await database.query<App>(
    `
    insert into apps (connection_id, qlik_app_id, name, enabled)
    values ($1, $2, $3, true)
    returning *
  `,
    [connectionId, app.qlik_app_id, app.name]
  );
  return result.rows[0];
}

export async function getAppRowById(database: DbClient, id: number): Promise<App | null> {
  const result = await database.query<App>("select * from apps where id = $1", [id]);
  return result.rows[0] ?? null;
}

/**
 * Sincroniza a lista de aplicativos de uma conexão.
 * Desativa todos os aplicativos existentes para a conexão e, em seguida,
 * insere ou atualiza a nova lista, garantindo que apenas os aplicativos
 * atuais permaneçam ativos.
 */
export async function syncApps(
  database: DbClient,
  connectionId: number,
  apps: Array<{ qlik_app_id: string; name: string }>
): Promise<{ synced: number }> {
  // 1. Desativa todos os aplicativos atuais para esta conexão
  await database.query("update apps set enabled = false where connection_id = $1", [connectionId]);

  if (apps.length === 0) {
    return { synced: 0 };
  }

  // 2. Constrói a query de UPSERT para a nova lista de aplicativos
  const columns = ["connection_id", "qlik_app_id", "name", "enabled"];
  const valuesPlaceholders = apps
    .map(
      (_, rowIndex) =>
        // ($1, $2, $3, true), ($5, $6, $7, true), ...
        `($${rowIndex * 3 + 1}, $${rowIndex * 3 + 2}, $${rowIndex * 3 + 3}, true)`
    )
    .join(", ");

  const sql = `
    insert into apps (connection_id, qlik_app_id, name, enabled)
    values ${valuesPlaceholders}
    on conflict (connection_id, qlik_app_id)
    do update set
      name = excluded.name,
      enabled = true,
      updated_at = now();
  `;

  const flatValues = apps.flatMap((app) => [connectionId, app.qlik_app_id, app.name]);
  const result = await database.query(sql, flatValues);
  return { synced: result.rowCount ?? 0 };
}

export const reportStatusValues = ["draft", "mapping", "valid", "published", "disabled"] as const;
export const reportStatusSchema = z.enum(reportStatusValues);
export type ReportStatus = z.infer<typeof reportStatusSchema>;

export const reportSchema = z.object({
  id: z.number(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  connection_id: z.number(),
  app_id: z.number(),
  active_template_version_id: z.number().nullable(),
  status: reportStatusSchema,
  default_page_size: z.number().nullable(),
  retain_raw_json: z.boolean(),
  created_by: z.string().nullable(),
  created_at: z.date(),
  updated_at: z.date(),
  published_at: z.date().nullable()
});

export type Report = z.infer<typeof reportSchema>;

export interface CreateReport {
  name: string;
  slug: string;
  description?: string;
  connection_id: number;
  app_id: number;
  default_page_size?: number;
  retain_raw_json?: boolean;
  created_by?: string;
}

export async function createReport(database: Database, report: CreateReport): Promise<Report> {
  const result = await database.query<Report>(
    `
    insert into reports (
      name, slug, description, connection_id, app_id, default_page_size, retain_raw_json, created_by
    ) values (
      $1, $2, $3, $4, $5, $6, $7, $8
    ) returning *
  `,
    [
      report.name,
      report.slug,
      report.description ?? null,
      report.connection_id,
      report.app_id,
      report.default_page_size ?? null,
      report.retain_raw_json ?? false,
      report.created_by ?? null
    ]
  );
  return result.rows[0];
}

export async function listReports(database: Database): Promise<Report[]> {
  const result = await database.query<Report>("select * from reports order by created_at desc");
  return result.rows;
}

export async function getReportById(database: DbClient, id: number): Promise<Report | null> {
  const result = await database.query<Report>("select * from reports where id = $1", [id]);
  return result.rows[0] ?? null;
}

export interface UpdateReport {
  name?: string;
  description?: string | null;
  app_id?: number;
  default_page_size?: number | null;
  retain_raw_json?: boolean;
}

/**
 * Atualiza a identificação de um Report. Bloqueado para reports com status
 * 'published' — nesse caso o chamador deve usar unpublish antes de editar.
 *
 * Trocar `app_id` é tratado à parte: as Tags já ligadas apontam para IDs de
 * campos/dimensões/medidas do catálogo do app antigo, que não existem (ou
 * significam outra coisa) no app novo — mantê-las geraria um Report "válido"
 * silenciosamente errado (mesma causa-raiz de um caso real de produção:
 * Tags "válidas" devolvendo o texto da Tag em vez do valor, por apontarem
 * para o catálogo errado). Por isso, ao trocar de app, as Tags da versão de
 * template ativa voltam para 'pending' e o Report volta para 'mapping',
 * forçando religar tudo pela tela de Tags antes de publicar de novo.
 */
export async function updateReport(database: Database, id: number, patch: UpdateReport): Promise<Report | null> {
  const current = await getReportById(database, id);
  if (!current) return null;
  if (current.status === "published") {
    throw new Error("Não é possível editar um Report publicado. Despublique-o primeiro.");
  }

  const appChanged = patch.app_id !== undefined && patch.app_id !== current.app_id;

  return database.transaction(async (client) => {
    const result = await client.query<Report>(
      `
      update reports set
        name = coalesce($2, name),
        description = coalesce($3, description),
        app_id = coalesce($4, app_id),
        default_page_size = coalesce($5, default_page_size),
        retain_raw_json = coalesce($6, retain_raw_json),
        status = case when $7 and status = 'valid' then 'mapping' else status end,
        updated_at = now()
      where id = $1
      returning *
    `,
      [
        id,
        patch.name ?? null,
        patch.description ?? null,
        patch.app_id ?? null,
        patch.default_page_size ?? null,
        patch.retain_raw_json ?? null,
        appChanged
      ]
    );
    const updated = result.rows[0] ?? null;

    if (appChanged && updated?.active_template_version_id) {
      await client.query(
        `
        update report_tags set
          source_type = null,
          source_id = null,
          source_label = null,
          source_library_id = null,
          source_expression = null,
          source_format = null,
          status = 'pending',
          updated_at = now()
        where template_version_id = $1
      `,
        [updated.active_template_version_id]
      );
    }

    return updated;
  });
}

export async function setReportStatus(database: DbClient, reportId: number, status: ReportStatus): Promise<void> {
  await database.query("update reports set status = $2, updated_at = now() where id = $1", [reportId, status]);
}

/**
 * Exclui um Report (cascateando suas versões de template e tags). Quando há
 * Jobs ou histórico de execuções referenciando o Report (`on delete
 * restrict`), a exclusão é bloqueada pelo Postgres (23503) e o Report é
 * apenas desativado — mesmo padrão de `deleteOrDisableJob`/`deleteOrDisableApp`.
 * Nesse caso, devolve os Jobs que bloquearam a exclusão para a UI oferecer
 * a exclusão em cascata (`deleteReportCascade`) com o operador ciente do
 * que será perdido.
 */
export async function deleteOrDisableReport(
  database: DbClient,
  id: number
): Promise<{ deleted: boolean; blockingJobs?: Array<{ id: number; name: string }> }> {
  try {
    await database.query("delete from reports where id = $1", [id]);
    return { deleted: true };
  } catch (error) {
    if (error instanceof Error && "code" in error && (error as { code?: string }).code === "23503") {
      const blocking = await database.query<{ id: number; name: string }>(
        "select id, name from jobs where report_id = $1 order by name",
        [id]
      );
      await database.query("update reports set status = $2, updated_at = now() where id = $1", [id, "disabled"]);
      return { deleted: false, blockingJobs: blocking.rows };
    }
    throw error;
  }
}

/**
 * Exclusão forçada: remove o Report junto com os Jobs vinculados (e, em
 * cascata via FK, os parâmetros e o histórico de execuções desses Jobs),
 * desvinculando-os antes de qualquer Task que os use — a Task em si não é
 * apagada, só perde esse Job. Roda em transação: ou tudo sai, ou nada sai.
 * Só deve ser chamada com confirmação explícita do operador (ele vê
 * exatamente o que vai perder antes de chamar isto).
 */
export async function deleteReportCascade(database: Database, id: number): Promise<{ deletedJobs: number }> {
  return database.transaction(async (client) => {
    const jobs = await client.query<{ id: number }>("select id from jobs where report_id = $1", [id]);
    const jobIds = jobs.rows.map((row) => row.id);
    if (jobIds.length > 0) {
      await client.query("delete from task_jobs where job_id = any($1)", [jobIds]);
      await client.query("delete from jobs where id = any($1)", [jobIds]);
    }
    await client.query("delete from reports where id = $1", [id]);
    return { deletedJobs: jobIds.length };
  });
}

export async function setActiveTemplateVersion(
  database: DbClient,
  reportId: number,
  templateVersionId: number
): Promise<void> {
  await database.query(
    "update reports set active_template_version_id = $2, updated_at = now() where id = $1",
    [reportId, templateVersionId]
  );
}

export const reportTemplateVersionSchema = z.object({
  id: z.number(),
  report_id: z.number(),
  version: z.number(),
  template_name: z.string(),
  original_file_name: z.string(),
  original_json: z.unknown(),
  canonical_json: z.unknown().nullable(),
  schema_version: z.number(),
  validation_errors: z.unknown().nullable(),
  is_legacy: z.boolean(),
  sha256: z.string(),
  created_at: z.date()
});

export type ReportTemplateVersion = z.infer<typeof reportTemplateVersionSchema>;

export interface CreateTemplateVersionForReport {
  reportId: number;
  templateName: string;
  originalFileName: string;
  originalJson: unknown;
  canonicalJson?: unknown;
  validationErrors?: unknown;
  isLegacy?: boolean;
  sha256: string;
}

/**
 * Cria a próxima versão de template para um report, incrementando o número
 * de versão com base na maior versão já existente para aquele report.
 */
export async function createTemplateVersionForReport(
  database: Database,
  input: CreateTemplateVersionForReport
): Promise<ReportTemplateVersion> {
  return database.transaction(async (client) => {
    const nextVersionResult = await client.query<{ next_version: number }>(
      `select coalesce(max(version), 0) + 1 as next_version
       from report_template_versions
       where report_id = $1`,
      [input.reportId]
    );
    const nextVersion = nextVersionResult.rows[0].next_version;

    const result = await client.query<ReportTemplateVersion>(
      `
      insert into report_template_versions (
        report_id, version, template_name, original_file_name, original_json,
        canonical_json, validation_errors, is_legacy, sha256
      ) values (
        $1, $2, $3, $4, $5, $6, $7, $8, $9
      ) returning *
    `,
      [
        input.reportId,
        nextVersion,
        input.templateName,
        input.originalFileName,
        JSON.stringify(input.originalJson),
        input.canonicalJson !== undefined ? JSON.stringify(input.canonicalJson) : null,
        input.validationErrors !== undefined ? JSON.stringify(input.validationErrors) : null,
        input.isLegacy ?? false,
        input.sha256
      ]
    );
    return result.rows[0];
  });
}

export async function getTemplateVersionById(database: DbClient, id: number): Promise<ReportTemplateVersion | null> {
  const result = await database.query<ReportTemplateVersion>(
    "select * from report_template_versions where id = $1",
    [id]
  );
  return result.rows[0] ?? null;
}

export async function listTemplateVersionsByReport(database: DbClient, reportId: number): Promise<ReportTemplateVersion[]> {
  const result = await database.query<ReportTemplateVersion>(
    "select * from report_template_versions where report_id = $1 order by version desc",
    [reportId]
  );
  return result.rows;
}

/**
 * Remove um aplicativo. Tenta exclusão física; se houver dependência
 * (Report referenciando o app — FK `reports_app_fk ... on delete restrict`),
 * a constraint do Postgres impede a exclusão e, em vez de propagar o erro,
 * o aplicativo é apenas desativado — nunca apagamos histórico silenciosamente.
 */
export async function deleteOrDisableApp(database: DbClient, id: number): Promise<{ deleted: boolean }> {
  try {
    await database.query("delete from apps where id = $1", [id]);
    return { deleted: true };
  } catch (error) {
    if (error instanceof Error && "code" in error && (error as { code?: string }).code === "23503") {
      await database.query("update apps set enabled = false, updated_at = now() where id = $1", [id]);
      return { deleted: false };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Tags do Report (correio.md §6-24)
// ---------------------------------------------------------------------------

export const tagSourceTypeValues = ["application", "field", "dimension", "measure", "expression"] as const;
export const tagSourceTypeSchema = z.enum(tagSourceTypeValues);
export type TagSourceType = z.infer<typeof tagSourceTypeSchema>;

export const tagStatusValues = ["pending", "configured", "invalid", "stale"] as const;
export const tagStatusSchema = z.enum(tagStatusValues);
export type TagStatus = z.infer<typeof tagStatusSchema>;

export const reportTagSchema = z.object({
  id: z.number(),
  template_version_id: z.number(),
  tag: z.string(),
  occurrence_count: z.number(),
  first_json_path: z.string(),
  template_order: z.number(),
  source_type: tagSourceTypeSchema.nullable(),
  source_id: z.string().nullable(),
  source_label: z.string().nullable(),
  source_library_id: z.string().nullable(),
  source_expression: z.string().nullable(),
  source_format: z.unknown().nullable(),
  sort_order: z.number().nullable(),
  group_name: z.string().nullable(),
  status: tagStatusSchema,
  updated_by: z.string().nullable(),
  created_at: z.date(),
  updated_at: z.date()
});

export type ReportTag = z.infer<typeof reportTagSchema>;

export interface DetectedTagInput {
  tag: string;
  occurrenceCount: number;
  firstJsonPath: string;
  templateOrder: number;
}

export interface TagOccurrenceInput {
  tag: string;
  jsonPath: string;
}

/**
 * Cria as linhas `report_tags` de uma versão de template recém-criada a
 * partir das Tags detectadas no JSON. Quando `previousTemplateVersionId` é
 * informado, reaproveita a ligação (tipo/origem/ordem/grupo/status) de Tags
 * com o mesmo nome já configuradas na versão anterior (correio.md §8) — Tags
 * que não existem mais no novo template simplesmente não são recriadas; a
 * versão anterior e suas próprias linhas permanecem intactas (histórico).
 */
export async function upsertTagsForTemplateVersion(
  database: Database,
  templateVersionId: number,
  detected: { tags: DetectedTagInput[]; occurrences: TagOccurrenceInput[] },
  previousTemplateVersionId?: number | null
): Promise<ReportTag[]> {
  return database.transaction(async (client) => {
    const previousByTag = new Map<string, ReportTag>();
    if (previousTemplateVersionId) {
      const previous = await client.query<ReportTag>(
        "select * from report_tags where template_version_id = $1",
        [previousTemplateVersionId]
      );
      for (const row of previous.rows) previousByTag.set(row.tag, row);
    }

    const created: ReportTag[] = [];
    for (const detectedTag of detected.tags) {
      const reuse = previousByTag.get(detectedTag.tag);
      const result = await client.query<ReportTag>(
        `
        insert into report_tags (
          template_version_id, tag, occurrence_count, first_json_path, template_order,
          source_type, source_id, source_label, source_library_id, source_expression,
          source_format, sort_order, group_name, status
        ) values (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
        ) returning *
      `,
        [
          templateVersionId,
          detectedTag.tag,
          detectedTag.occurrenceCount,
          detectedTag.firstJsonPath,
          detectedTag.templateOrder,
          reuse?.source_type ?? null,
          reuse?.source_id ?? null,
          reuse?.source_label ?? null,
          reuse?.source_library_id ?? null,
          reuse?.source_expression ?? null,
          reuse?.source_format !== undefined ? JSON.stringify(reuse?.source_format ?? null) : null,
          reuse?.sort_order ?? null,
          reuse?.group_name ?? null,
          reuse?.status ?? "pending"
        ]
      );
      created.push(result.rows[0]);
    }

    if (detected.occurrences.length > 0) {
      const tagIdByName = new Map(created.map((row) => [row.tag, row.id]));
      const occurrencesByTag = new Map<string, number>();
      const columns = ["report_tag_id", "json_path", "occurrence_index"];
      const values: unknown[] = [];
      const placeholders: string[] = [];

      for (const occurrence of detected.occurrences) {
        const tagId = tagIdByName.get(occurrence.tag);
        if (!tagId) continue;
        const occurrenceIndex = occurrencesByTag.get(occurrence.tag) ?? 0;
        occurrencesByTag.set(occurrence.tag, occurrenceIndex + 1);

        const base = values.length;
        placeholders.push(`($${base + 1}, $${base + 2}, $${base + 3})`);
        values.push(tagId, occurrence.jsonPath, occurrenceIndex);
      }

      if (placeholders.length > 0) {
        await client.query(
          `insert into report_tag_occurrences (${columns.join(", ")}) values ${placeholders.join(", ")}`,
          values
        );
      }
    }

    return created;
  });
}

export async function listReportTagsByTemplateVersion(database: DbClient, templateVersionId: number): Promise<ReportTag[]> {
  const result = await database.query<ReportTag>(
    "select * from report_tags where template_version_id = $1 order by template_order asc",
    [templateVersionId]
  );
  return result.rows;
}

export async function getReportTagById(database: DbClient, id: number): Promise<ReportTag | null> {
  const result = await database.query<ReportTag>("select * from report_tags where id = $1", [id]);
  return result.rows[0] ?? null;
}

export interface UpdateReportTag {
  source_type: TagSourceType | null;
  source_id?: string | null;
  source_label?: string | null;
  source_library_id?: string | null;
  source_expression?: string | null;
  source_format?: unknown;
  sort_order?: number | null;
  group_name?: string | null;
  status: TagStatus;
  updated_by?: string | null;
}

export async function updateReportTag(database: DbClient, id: number, patch: UpdateReportTag): Promise<ReportTag | null> {
  const result = await database.query<ReportTag>(
    `
    update report_tags set
      source_type = $2,
      source_id = $3,
      source_label = $4,
      source_library_id = $5,
      source_expression = $6,
      source_format = $7,
      sort_order = $8,
      group_name = $9,
      status = $10,
      updated_by = $11,
      updated_at = now()
    where id = $1
    returning *
  `,
    [
      id,
      patch.source_type,
      patch.source_id ?? null,
      patch.source_label ?? null,
      patch.source_library_id ?? null,
      patch.source_expression ?? null,
      patch.source_format !== undefined ? JSON.stringify(patch.source_format) : null,
      patch.sort_order ?? null,
      patch.group_name ?? null,
      patch.status,
      patch.updated_by ?? null
    ]
  );
  return result.rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// Jobs (correio.md módulo 2): configuração operacional de um Report.
// ---------------------------------------------------------------------------

export const jobStatusValues = ["active", "inactive"] as const;
export const jobStatusSchema = z.enum(jobStatusValues);
export type JobStatus = z.infer<typeof jobStatusSchema>;

export const jobDestinationTypeValues = ["file", "postgres", "file_and_postgres"] as const;
export const jobDestinationTypeSchema = z.enum(jobDestinationTypeValues);
export type JobDestinationType = z.infer<typeof jobDestinationTypeSchema>;

export const jobPersistStrategyValues = ["append", "replace", "upsert"] as const;
export const jobPersistStrategySchema = z.enum(jobPersistStrategyValues);
export type JobPersistStrategy = z.infer<typeof jobPersistStrategySchema>;

export const jobConcurrencyPolicyValues = ["reject", "queue", "allow"] as const;
export const jobConcurrencyPolicySchema = z.enum(jobConcurrencyPolicyValues);
export type JobConcurrencyPolicy = z.infer<typeof jobConcurrencyPolicySchema>;

export const jobSchema = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string().nullable(),
  report_id: z.number(),
  status: jobStatusSchema,
  destination_type: jobDestinationTypeSchema,
  output_filename_mode: z.enum(["default", "custom"]),
  output_filename: z.string().nullable(),
  output_directory: z.string().nullable(),
  protect_output_file: z.boolean(),
  key_event_check_expression: z.string().nullable(),
  pg_schema: z.string().nullable(),
  pg_table: z.string().nullable(),
  pg_persist_strategy: jobPersistStrategySchema.nullable(),
  pg_upsert_keys: z.array(z.string()).nullable(),
  pg_batch_size: z.number(),
  max_retries: z.number(),
  retry_interval_ms: z.number(),
  timeout_ms: z.number(),
  concurrency_policy: jobConcurrencyPolicySchema,
  created_at: z.date(),
  updated_at: z.date()
});

export type Job = z.infer<typeof jobSchema>;

export interface CreateJob {
  name: string;
  description?: string | null;
  report_id: number;
  status?: JobStatus;
  destination_type?: JobDestinationType;
  output_filename_mode?: "default" | "custom";
  output_filename?: string | null;
  output_directory?: string | null;
  protect_output_file?: boolean;
  key_event_check_expression?: string | null;
  pg_schema?: string | null;
  pg_table?: string | null;
  pg_persist_strategy?: JobPersistStrategy | null;
  pg_upsert_keys?: string[] | null;
  pg_batch_size?: number;
  max_retries?: number;
  retry_interval_ms?: number;
  timeout_ms?: number;
  concurrency_policy?: JobConcurrencyPolicy;
}

export type UpdateJob = Partial<CreateJob>;

function jobDefaults(job: CreateJob): Required<Omit<CreateJob, "description" | "output_filename" | "output_directory" | "key_event_check_expression" | "pg_schema" | "pg_table" | "pg_persist_strategy" | "pg_upsert_keys">> &
  Pick<CreateJob, "description" | "output_filename" | "output_directory" | "key_event_check_expression" | "pg_schema" | "pg_table" | "pg_persist_strategy" | "pg_upsert_keys"> {
  return {
    name: job.name,
    description: job.description ?? null,
    report_id: job.report_id,
    status: job.status ?? "active",
    destination_type: job.destination_type ?? "file",
    output_filename_mode: job.output_filename_mode ?? "default",
    output_filename: job.output_filename ?? null,
    output_directory: job.output_directory ?? null,
    protect_output_file: job.protect_output_file ?? false,
    key_event_check_expression: job.key_event_check_expression ?? null,
    pg_schema: job.pg_schema ?? null,
    pg_table: job.pg_table ?? null,
    pg_persist_strategy: job.pg_persist_strategy ?? null,
    pg_upsert_keys: job.pg_upsert_keys ?? null,
    pg_batch_size: job.pg_batch_size ?? 500,
    max_retries: job.max_retries ?? 0,
    retry_interval_ms: job.retry_interval_ms ?? 0,
    timeout_ms: job.timeout_ms ?? 120000,
    concurrency_policy: job.concurrency_policy ?? "reject"
  };
}

export async function createJob(database: Database, job: CreateJob): Promise<Job> {
  const v = jobDefaults(job);
  const result = await database.query<Job>(
    `
    insert into jobs (
      name, description, report_id, status, destination_type, output_filename_mode,
      output_filename, output_directory, protect_output_file, key_event_check_expression,
      pg_schema, pg_table, pg_persist_strategy, pg_upsert_keys, pg_batch_size,
      max_retries, retry_interval_ms, timeout_ms, concurrency_policy
    ) values (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19
    ) returning *
  `,
    [
      v.name, v.description, v.report_id, v.status, v.destination_type, v.output_filename_mode,
      v.output_filename, v.output_directory, v.protect_output_file, v.key_event_check_expression,
      v.pg_schema, v.pg_table, v.pg_persist_strategy, v.pg_upsert_keys, v.pg_batch_size,
      v.max_retries, v.retry_interval_ms, v.timeout_ms, v.concurrency_policy
    ]
  );
  return result.rows[0];
}

export interface JobListItem extends Job {
  report_name: string;
  app_name: string | null;
  last_execution_status: string | null;
  last_execution_at: Date | null;
}

/**
 * Lista Jobs com o nome do Report associado e um resumo da última execução —
 * junta com a linha mais recente de `job_executions` via LATERAL, no mesmo
 * espírito do join `apps`↔`extraction_runs` já usado em `listRuns`.
 */
export async function listJobs(database: Database): Promise<JobListItem[]> {
  const result = await database.query<JobListItem>(`
    select
      j.*,
      r.name as report_name,
      a.name as app_name,
      last_exec.status as last_execution_status,
      last_exec.finished_at as last_execution_at
    from jobs j
    join reports r on r.id = j.report_id
    left join apps a on a.id = r.app_id
    left join lateral (
      select status, finished_at
      from job_executions
      where job_id = j.id
      order by created_at desc
      limit 1
    ) last_exec on true
    order by j.name asc
  `);
  return result.rows;
}

export async function getJobById(database: DbClient, id: number): Promise<Job | null> {
  const result = await database.query<Job>("select * from jobs where id = $1", [id]);
  return result.rows[0] ?? null;
}

export async function updateJob(database: Database, id: number, patch: UpdateJob): Promise<Job | null> {
  const current = await getJobById(database, id);
  if (!current) return null;

  const merged = jobDefaults({
    name: patch.name ?? current.name,
    description: patch.description !== undefined ? patch.description : current.description,
    report_id: patch.report_id ?? current.report_id,
    status: patch.status ?? current.status,
    destination_type: patch.destination_type ?? current.destination_type,
    output_filename_mode: patch.output_filename_mode ?? current.output_filename_mode,
    output_filename: patch.output_filename !== undefined ? patch.output_filename : current.output_filename,
    output_directory: patch.output_directory !== undefined ? patch.output_directory : current.output_directory,
    protect_output_file: patch.protect_output_file ?? current.protect_output_file,
    key_event_check_expression:
      patch.key_event_check_expression !== undefined ? patch.key_event_check_expression : current.key_event_check_expression,
    pg_schema: patch.pg_schema !== undefined ? patch.pg_schema : current.pg_schema,
    pg_table: patch.pg_table !== undefined ? patch.pg_table : current.pg_table,
    pg_persist_strategy: patch.pg_persist_strategy !== undefined ? patch.pg_persist_strategy : current.pg_persist_strategy,
    pg_upsert_keys: patch.pg_upsert_keys !== undefined ? patch.pg_upsert_keys : current.pg_upsert_keys,
    pg_batch_size: patch.pg_batch_size ?? current.pg_batch_size,
    max_retries: patch.max_retries ?? current.max_retries,
    retry_interval_ms: patch.retry_interval_ms ?? current.retry_interval_ms,
    timeout_ms: patch.timeout_ms ?? current.timeout_ms,
    concurrency_policy: patch.concurrency_policy ?? current.concurrency_policy
  });

  const result = await database.query<Job>(
    `
    update jobs set
      name = $2, description = $3, report_id = $4, status = $5, destination_type = $6,
      output_filename_mode = $7, output_filename = $8, output_directory = $9,
      protect_output_file = $10, key_event_check_expression = $11, pg_schema = $12,
      pg_table = $13, pg_persist_strategy = $14, pg_upsert_keys = $15, pg_batch_size = $16,
      max_retries = $17, retry_interval_ms = $18, timeout_ms = $19, concurrency_policy = $20,
      updated_at = now()
    where id = $1
    returning *
  `,
    [
      id, merged.name, merged.description, merged.report_id, merged.status, merged.destination_type,
      merged.output_filename_mode, merged.output_filename, merged.output_directory,
      merged.protect_output_file, merged.key_event_check_expression, merged.pg_schema,
      merged.pg_table, merged.pg_persist_strategy, merged.pg_upsert_keys, merged.pg_batch_size,
      merged.max_retries, merged.retry_interval_ms, merged.timeout_ms, merged.concurrency_policy
    ]
  );
  return result.rows[0] ?? null;
}

export async function setJobStatus(database: DbClient, id: number, status: JobStatus): Promise<void> {
  await database.query("update jobs set status = $2, updated_at = now() where id = $1", [id, status]);
}

/**
 * Remove um Job. Tenta exclusão física; se houver histórico (`job_executions`
 * ou `task_jobs` referenciando este Job — FKs `on delete restrict`), a
 * constraint impede a exclusão e o Job é apenas desativado (correio.md §6:
 * "Não apagar fisicamente Reports, Jobs ou Tasks que possuam histórico").
 */
export async function deleteOrDisableJob(database: DbClient, id: number): Promise<{ deleted: boolean }> {
  try {
    await database.query("delete from jobs where id = $1", [id]);
    return { deleted: true };
  } catch (error) {
    if (error instanceof Error && "code" in error && (error as { code?: string }).code === "23503") {
      await database.query("update jobs set status = 'inactive', updated_at = now() where id = $1", [id]);
      return { deleted: false };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Parâmetros do Job (correio.md módulo 2, "Parâmetros") — cada linha vira,
// na execução, uma seleção de campo no Qlik (jobParameters.ts resolve os
// valores; qlik.ts aplica via applyFieldSelections).
// ---------------------------------------------------------------------------

export const jobParameterValueModeValues = ["fixed", "manual", "computed"] as const;
export const jobParameterValueModeSchema = z.enum(jobParameterValueModeValues);
export type JobParameterValueMode = z.infer<typeof jobParameterValueModeSchema>;

export const jobParameterComputedKindValues = [
  "current_date",
  "previous_day",
  "first_day_of_month",
  "last_day_of_month",
  "previous_month"
] as const;
export const jobParameterComputedKindSchema = z.enum(jobParameterComputedKindValues);
export type JobParameterComputedKind = z.infer<typeof jobParameterComputedKindSchema>;

export const jobParameterSchema = z.object({
  id: z.number(),
  job_id: z.number(),
  field_name: z.string(),
  value_mode: jobParameterValueModeSchema,
  fixed_value: z.string().nullable(),
  computed_kind: jobParameterComputedKindSchema.nullable(),
  sort_order: z.number(),
  created_at: z.date(),
  updated_at: z.date()
});

export type JobParameter = z.infer<typeof jobParameterSchema>;

export interface CreateJobParameterInput {
  field_name: string;
  value_mode: JobParameterValueMode;
  fixed_value?: string | null;
  computed_kind?: JobParameterComputedKind | null;
  sort_order?: number;
}

/**
 * Substitui todos os parâmetros de um Job (padrão "substituir tudo" de
 * `syncApps`) — mais simples e seguro do que tentar diffar linha a linha
 * numa tela onde tudo é salvo junto com o formulário do Job.
 */
export async function replaceJobParameters(
  database: Database,
  jobId: number,
  parameters: CreateJobParameterInput[]
): Promise<JobParameter[]> {
  return database.transaction(async (client) => {
    await client.query("delete from job_parameters where job_id = $1", [jobId]);
    const created: JobParameter[] = [];
    for (const [index, param] of parameters.entries()) {
      const result = await client.query<JobParameter>(
        `
        insert into job_parameters (job_id, field_name, value_mode, fixed_value, computed_kind, sort_order)
        values ($1, $2, $3, $4, $5, $6)
        returning *
      `,
        [
          jobId,
          param.field_name,
          param.value_mode,
          param.fixed_value ?? null,
          param.computed_kind ?? null,
          param.sort_order ?? index
        ]
      );
      created.push(result.rows[0]);
    }
    return created;
  });
}

export async function listJobParameters(database: DbClient, jobId: number): Promise<JobParameter[]> {
  const result = await database.query<JobParameter>(
    "select * from job_parameters where job_id = $1 order by sort_order asc",
    [jobId]
  );
  return result.rows;
}

// ---------------------------------------------------------------------------
// Tasks (correio.md módulo 3): dispara um ou mais Jobs manualmente ou por
// agendamento.
// ---------------------------------------------------------------------------

export const taskStatusValues = ["active", "paused", "inactive"] as const;
export const taskStatusSchema = z.enum(taskStatusValues);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const taskTriggerTypeValues = ["manual", "datetime", "interval", "daily", "weekly", "monthly", "cron", "after_task"] as const;
export const taskTriggerTypeSchema = z.enum(taskTriggerTypeValues);
export type TaskTriggerType = z.infer<typeof taskTriggerTypeSchema>;

export const taskExecutionModeValues = ["sequential", "parallel"] as const;
export const taskExecutionModeSchema = z.enum(taskExecutionModeValues);
export type TaskExecutionMode = z.infer<typeof taskExecutionModeSchema>;

export const taskFailurePolicyValues = ["stop_on_error", "continue_on_error"] as const;
export const taskFailurePolicySchema = z.enum(taskFailurePolicyValues);
export type TaskFailurePolicy = z.infer<typeof taskFailurePolicySchema>;

export const taskSchema = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string().nullable(),
  status: taskStatusSchema,
  trigger_type: taskTriggerTypeSchema,
  timezone: z.string(),
  starts_at: z.date().nullable(),
  ends_at: z.date().nullable(),
  interval_seconds: z.number().nullable(),
  days_of_week: z.array(z.number()).nullable(),
  time_of_day: z.string().nullable(),
  cron_expression: z.string().nullable(),
  execution_mode: taskExecutionModeSchema,
  failure_policy: taskFailurePolicySchema,
  after_task_id: z.number().nullable(),
  run_on_parent_failure: z.boolean(),
  next_run_at: z.date().nullable(),
  last_run_at: z.date().nullable(),
  last_run_status: z.string().nullable(),
  created_at: z.date(),
  updated_at: z.date()
});

export type Task = z.infer<typeof taskSchema>;

export interface CreateTask {
  name: string;
  description?: string | null;
  status?: TaskStatus;
  trigger_type: TaskTriggerType;
  timezone?: string;
  starts_at?: Date | null;
  ends_at?: Date | null;
  interval_seconds?: number | null;
  days_of_week?: number[] | null;
  time_of_day?: string | null;
  cron_expression?: string | null;
  execution_mode?: TaskExecutionMode;
  failure_policy?: TaskFailurePolicy;
  after_task_id?: number | null;
  run_on_parent_failure?: boolean;
  next_run_at?: Date | null;
}

export type UpdateTask = Partial<CreateTask>;

function taskDefaults(task: CreateTask) {
  return {
    name: task.name,
    description: task.description ?? null,
    status: task.status ?? "active",
    trigger_type: task.trigger_type,
    timezone: task.timezone ?? "America/Sao_Paulo",
    starts_at: task.starts_at ?? null,
    ends_at: task.ends_at ?? null,
    interval_seconds: task.interval_seconds ?? null,
    days_of_week: task.days_of_week ?? null,
    time_of_day: task.time_of_day ?? null,
    cron_expression: task.cron_expression ?? null,
    execution_mode: task.execution_mode ?? "sequential",
    failure_policy: task.failure_policy ?? "stop_on_error",
    after_task_id: task.after_task_id ?? null,
    run_on_parent_failure: task.run_on_parent_failure ?? false,
    next_run_at: task.next_run_at ?? null
  };
}

export async function createTask(database: Database, task: CreateTask): Promise<Task> {
  const v = taskDefaults(task);
  const result = await database.query<Task>(
    `
    insert into tasks (
      name, description, status, trigger_type, timezone, starts_at, ends_at,
      interval_seconds, days_of_week, time_of_day, cron_expression,
      execution_mode, failure_policy, after_task_id, run_on_parent_failure, next_run_at
    ) values (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16
    ) returning *
  `,
    [
      v.name, v.description, v.status, v.trigger_type, v.timezone, v.starts_at, v.ends_at,
      v.interval_seconds, v.days_of_week, v.time_of_day, v.cron_expression,
      v.execution_mode, v.failure_policy, v.after_task_id, v.run_on_parent_failure, v.next_run_at
    ]
  );
  return result.rows[0];
}

export async function listTasks(database: Database): Promise<Task[]> {
  const result = await database.query<Task>("select * from tasks order by name asc");
  return result.rows;
}

export async function getTaskById(database: DbClient, id: number): Promise<Task | null> {
  const result = await database.query<Task>("select * from tasks where id = $1", [id]);
  return result.rows[0] ?? null;
}

export async function updateTask(database: Database, id: number, patch: UpdateTask): Promise<Task | null> {
  const current = await getTaskById(database, id);
  if (!current) return null;

  const merged = taskDefaults({
    name: patch.name ?? current.name,
    description: patch.description !== undefined ? patch.description : current.description,
    status: patch.status ?? current.status,
    trigger_type: patch.trigger_type ?? current.trigger_type,
    timezone: patch.timezone ?? current.timezone,
    starts_at: patch.starts_at !== undefined ? patch.starts_at : current.starts_at,
    ends_at: patch.ends_at !== undefined ? patch.ends_at : current.ends_at,
    interval_seconds: patch.interval_seconds !== undefined ? patch.interval_seconds : current.interval_seconds,
    days_of_week: patch.days_of_week !== undefined ? patch.days_of_week : current.days_of_week,
    time_of_day: patch.time_of_day !== undefined ? patch.time_of_day : current.time_of_day,
    cron_expression: patch.cron_expression !== undefined ? patch.cron_expression : current.cron_expression,
    execution_mode: patch.execution_mode ?? current.execution_mode,
    failure_policy: patch.failure_policy ?? current.failure_policy,
    after_task_id: patch.after_task_id !== undefined ? patch.after_task_id : current.after_task_id,
    run_on_parent_failure: patch.run_on_parent_failure !== undefined ? patch.run_on_parent_failure : current.run_on_parent_failure,
    next_run_at: patch.next_run_at !== undefined ? patch.next_run_at : current.next_run_at
  });

  const result = await database.query<Task>(
    `
    update tasks set
      name = $2, description = $3, status = $4, trigger_type = $5, timezone = $6,
      starts_at = $7, ends_at = $8, interval_seconds = $9, days_of_week = $10,
      time_of_day = $11, cron_expression = $12, execution_mode = $13, failure_policy = $14,
      after_task_id = $15, run_on_parent_failure = $16, next_run_at = $17, updated_at = now()
    where id = $1
    returning *
  `,
    [
      id, merged.name, merged.description, merged.status, merged.trigger_type, merged.timezone,
      merged.starts_at, merged.ends_at, merged.interval_seconds, merged.days_of_week,
      merged.time_of_day, merged.cron_expression, merged.execution_mode, merged.failure_policy,
      merged.after_task_id, merged.run_on_parent_failure, merged.next_run_at
    ]
  );
  return result.rows[0] ?? null;
}

/**
 * Tasks encadeadas para disparar após a conclusão de `parentTaskId`
 * (trigger_type = 'after_task'), usada por `runTaskExecution` no fim de cada
 * execução (correio.md módulo 3 — encadeamento entre Tasks).
 */
export async function listTasksChainedAfter(database: DbClient, parentTaskId: number): Promise<Task[]> {
  const result = await database.query<Task>(
    `select * from tasks where trigger_type = 'after_task' and after_task_id = $1 and status = 'active'`,
    [parentTaskId]
  );
  return result.rows;
}

export async function setTaskStatus(database: DbClient, id: number, status: TaskStatus): Promise<void> {
  await database.query("update tasks set status = $2, updated_at = now() where id = $1", [id, status]);
}

/**
 * Grava a próxima execução calculada pelo scheduler (`computeNextRun`) e,
 * opcionalmente, o resultado da última execução — chamado a cada tick do
 * scheduler depois de disparar (ou pular) uma Task.
 */
export async function setTaskNextRun(
  database: DbClient,
  id: number,
  nextRunAt: Date | null,
  lastRun?: { at: Date; status: string }
): Promise<void> {
  await database.query(
    `
    update tasks set
      next_run_at = $2,
      last_run_at = coalesce($3, last_run_at),
      last_run_status = coalesce($4, last_run_status),
      updated_at = now()
    where id = $1
  `,
    [id, nextRunAt, lastRun?.at ?? null, lastRun?.status ?? null]
  );
}

/**
 * Remove uma Task. Tenta exclusão física; se houver histórico
 * (`task_executions` referenciando esta Task), a constraint impede e a Task
 * é apenas desativada.
 */
export async function deleteOrDisableTask(database: DbClient, id: number): Promise<{ deleted: boolean }> {
  try {
    await database.query("delete from tasks where id = $1", [id]);
    return { deleted: true };
  } catch (error) {
    if (error instanceof Error && "code" in error && (error as { code?: string }).code === "23503") {
      await database.query("update tasks set status = 'inactive', updated_at = now() where id = $1", [id]);
      return { deleted: false };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Jobs associados a uma Task (task_jobs) — mesma técnica de "substituir
// tudo" de `syncApps`/`replaceJobParameters`.
// ---------------------------------------------------------------------------

export interface TaskJobInput {
  job_id: number;
  sort_order?: number;
}

export interface TaskJobRow {
  id: number;
  task_id: number;
  job_id: number;
  sort_order: number;
  job_name: string;
  report_id: number;
}

export async function replaceTaskJobs(database: Database, taskId: number, jobs: TaskJobInput[]): Promise<void> {
  await database.transaction(async (client) => {
    await client.query("delete from task_jobs where task_id = $1", [taskId]);
    for (const [index, job] of jobs.entries()) {
      await client.query(
        "insert into task_jobs (task_id, job_id, sort_order) values ($1, $2, $3)",
        [taskId, job.job_id, job.sort_order ?? index]
      );
    }
  });
}

export async function listTaskJobs(database: DbClient, taskId: number): Promise<TaskJobRow[]> {
  const result = await database.query<TaskJobRow>(
    `
    select tj.id, tj.task_id, tj.job_id, tj.sort_order, j.name as job_name, j.report_id
    from task_jobs tj
    join jobs j on j.id = tj.job_id
    where tj.task_id = $1
    order by tj.sort_order asc
  `,
    [taskId]
  );
  return result.rows;
}

// ---------------------------------------------------------------------------
// Histórico de execuções (correio.md módulo 4): task_executions,
// job_executions e job_execution_logs.
// ---------------------------------------------------------------------------

export const executionStatusValues = [
  "pending",
  "queued",
  "running",
  "success",
  "partial_success",
  "failed",
  "cancelled",
  "timeout",
  "skipped"
] as const;
export const executionStatusSchema = z.enum(executionStatusValues);
export type ExecutionStatus = z.infer<typeof executionStatusSchema>;

export const executionTriggerTypeValues = ["manual", "scheduled"] as const;
export const executionTriggerTypeSchema = z.enum(executionTriggerTypeValues);
export type ExecutionTriggerType = z.infer<typeof executionTriggerTypeSchema>;

export const jobExecutionSchema = z.object({
  id: z.number(),
  task_execution_id: z.number().nullable(),
  job_id: z.number(),
  report_id: z.number(),
  started_by: z.string().nullable(),
  trigger_type: executionTriggerTypeSchema,
  parameters_resolved: z.unknown().nullable(),
  status: executionStatusSchema,
  started_at: z.date().nullable(),
  finished_at: z.date().nullable(),
  rows_read: z.number().nullable(),
  rows_transformed: z.number().nullable(),
  rows_written: z.number().nullable(),
  rows_rejected: z.number().nullable(),
  output_file: z.string().nullable(),
  pg_destination: z.string().nullable(),
  attempt_number: z.number(),
  error_message: z.string().nullable(),
  result_summary: z.string().nullable(),
  created_at: z.date()
});

export type JobExecution = z.infer<typeof jobExecutionSchema>;

export interface CreateJobExecutionInput {
  task_execution_id?: number | null;
  job_id: number;
  report_id: number;
  started_by?: string | null;
  trigger_type: ExecutionTriggerType;
  attempt_number?: number;
}

export async function createJobExecution(database: Database, input: CreateJobExecutionInput): Promise<JobExecution> {
  const result = await database.query<JobExecution>(
    `
    insert into job_executions (
      task_execution_id, job_id, report_id, started_by, trigger_type, status, started_at, attempt_number
    ) values ($1, $2, $3, $4, $5, 'running', now(), $6)
    returning *
  `,
    [
      input.task_execution_id ?? null,
      input.job_id,
      input.report_id,
      input.started_by ?? null,
      input.trigger_type,
      input.attempt_number ?? 1
    ]
  );
  return result.rows[0];
}

export interface UpdateJobExecutionInput {
  status: ExecutionStatus;
  finished_at?: Date;
  parameters_resolved?: unknown;
  rows_read?: number | null;
  rows_transformed?: number | null;
  rows_written?: number | null;
  rows_rejected?: number | null;
  output_file?: string | null;
  pg_destination?: string | null;
  error_message?: string | null;
  result_summary?: string | null;
}

export async function updateJobExecution(database: DbClient, id: number, patch: UpdateJobExecutionInput): Promise<void> {
  await database.query(
    `
    update job_executions set
      status = $2,
      finished_at = coalesce($3, finished_at),
      parameters_resolved = coalesce($4, parameters_resolved),
      rows_read = coalesce($5, rows_read),
      rows_transformed = coalesce($6, rows_transformed),
      rows_written = coalesce($7, rows_written),
      rows_rejected = coalesce($8, rows_rejected),
      output_file = coalesce($9, output_file),
      pg_destination = coalesce($10, pg_destination),
      error_message = coalesce($11, error_message),
      result_summary = coalesce($12, result_summary)
    where id = $1
  `,
    [
      id,
      patch.status,
      patch.finished_at ?? null,
      patch.parameters_resolved !== undefined ? JSON.stringify(patch.parameters_resolved) : null,
      patch.rows_read ?? null,
      patch.rows_transformed ?? null,
      patch.rows_written ?? null,
      patch.rows_rejected ?? null,
      patch.output_file ?? null,
      patch.pg_destination ?? null,
      patch.error_message ?? null,
      patch.result_summary ?? null
    ]
  );
}

export interface JobExecutionFilters {
  jobId?: number;
  reportId?: number;
  appId?: number;
  taskId?: number;
  status?: ExecutionStatus;
  triggerType?: ExecutionTriggerType;
  from?: Date;
  to?: Date;
  /** Página (1-based) e tamanho de página para paginação da tela de Histórico. */
  page?: number;
  pageSize?: number;
}

/** Linha de `job_executions` com nomes já resolvidos (Job/Report/Aplicação) — usada na tela de Histórico, que hoje não mostra nenhum deles. */
export interface JobExecutionListRow extends JobExecution {
  job_name: string;
  report_name: string;
  app_name: string | null;
}

export interface JobExecutionPage {
  rows: JobExecutionListRow[];
  total: number;
  page: number;
  pageSize: number;
}

const JOB_EXECUTIONS_DEFAULT_PAGE_SIZE = 50;
const JOB_EXECUTIONS_MAX_PAGE_SIZE = 200;

/**
 * Lista execuções de Job com filtros combináveis (correio.md §7 "Histórico":
 * período/task/job/report/aplicação/status/manual-ou-agendada) e paginação
 * (página 1-based). Junta com `jobs`/`reports`/`apps` só para permitir o
 * filtro por `appId` — os campos retornados continuam sendo os de
 * `job_executions`.
 */
export async function listJobExecutions(database: DbClient, filters: JobExecutionFilters = {}): Promise<JobExecutionPage> {
  const clauses: string[] = [];
  const params: unknown[] = [];

  function addFilter(clause: string, value: unknown) {
    params.push(value);
    clauses.push(clause.replace("$$", `$${params.length}`));
  }

  if (filters.jobId !== undefined) addFilter("je.job_id = $$", filters.jobId);
  if (filters.reportId !== undefined) addFilter("je.report_id = $$", filters.reportId);
  if (filters.taskId !== undefined) addFilter("t.id = $$", filters.taskId);
  if (filters.appId !== undefined) addFilter("r.app_id = $$", filters.appId);
  if (filters.status !== undefined) addFilter("je.status = $$", filters.status);
  if (filters.triggerType !== undefined) addFilter("je.trigger_type = $$", filters.triggerType);
  if (filters.from !== undefined) addFilter("je.created_at >= $$", filters.from);
  if (filters.to !== undefined) addFilter("je.created_at <= $$", filters.to);

  const where = clauses.length > 0 ? `where ${clauses.join(" and ")}` : "";

  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(JOB_EXECUTIONS_MAX_PAGE_SIZE, Math.max(1, filters.pageSize ?? JOB_EXECUTIONS_DEFAULT_PAGE_SIZE));
  const offset = (page - 1) * pageSize;

  const countResult = await database.query<{ count: string }>(
    `
    select count(*)::text as count
    from job_executions je
    join reports r on r.id = je.report_id
    left join task_executions t on t.id = je.task_execution_id
    ${where}
  `,
    params
  );

  const result = await database.query<JobExecutionListRow>(
    `
    select je.*, j.name as job_name, r.name as report_name, a.name as app_name
    from job_executions je
    join jobs j on j.id = je.job_id
    join reports r on r.id = je.report_id
    left join apps a on a.id = r.app_id
    left join task_executions t on t.id = je.task_execution_id
    ${where}
    order by je.created_at desc
    limit $${params.length + 1} offset $${params.length + 2}
  `,
    [...params, pageSize, offset]
  );
  return { rows: result.rows, total: Number(countResult.rows[0]?.count ?? 0), page, pageSize };
}

export async function getJobExecutionById(database: DbClient, id: number): Promise<JobExecution | null> {
  const result = await database.query<JobExecution>("select * from job_executions where id = $1", [id]);
  return result.rows[0] ?? null;
}

/** Retenção do histórico de execuções — chamada periodicamente pelo scheduler. */
export const EXECUTION_RETENTION_HOURS = 48;

/**
 * Apaga execuções de Job e de Task encerradas há mais de
 * `EXECUTION_RETENTION_HOURS` (48h por padrão). Nunca apaga execuções em
 * andamento (`pending`/`queued`/`running`), mesmo que estejam "penduradas"
 * há mais tempo que isso — evita apagar uma execução ainda ativa por engano.
 * `job_execution_logs` cai junto por `on delete cascade`; `job_executions`
 * que apontava para uma `task_executions` apagada fica com
 * `task_execution_id = null` (`on delete set null`), então a ordem de
 * exclusão aqui não importa.
 */
export async function cleanupOldExecutions(
  database: DbClient,
  retentionHours: number = EXECUTION_RETENTION_HOURS
): Promise<{ jobExecutionsDeleted: number; taskExecutionsDeleted: number }> {
  const cutoff = new Date(Date.now() - retentionHours * 60 * 60 * 1000);
  const activeStatuses = ["pending", "queued", "running"];

  const jobResult = await database.query(
    `delete from job_executions where created_at < $1 and status <> all($2::text[])`,
    [cutoff, activeStatuses]
  );
  const taskResult = await database.query(
    `delete from task_executions where created_at < $1 and status <> all($2::text[])`,
    [cutoff, activeStatuses]
  );

  return { jobExecutionsDeleted: jobResult.rowCount ?? 0, taskExecutionsDeleted: taskResult.rowCount ?? 0 };
}

/**
 * Última execução com sucesso de um Job — usado pelo `key_event_check_expression`
 * (comparar o valor da expressão desta rodada com o da última bem-sucedida).
 */
export async function getLastSuccessfulJobExecution(database: DbClient, jobId: number): Promise<JobExecution | null> {
  const result = await database.query<JobExecution>(
    `
    select * from job_executions
    where job_id = $1 and status = 'success'
    order by created_at desc
    limit 1
  `,
    [jobId]
  );
  return result.rows[0] ?? null;
}

export async function hasRunningJobExecution(database: DbClient, jobId: number): Promise<boolean> {
  const result = await database.query(
    "select 1 from job_executions where job_id = $1 and status = 'running' limit 1",
    [jobId]
  );
  return result.rows.length > 0;
}

export interface JobExecutionLog {
  id: number;
  job_execution_id: number;
  step: string;
  level: "info" | "warning" | "error";
  message: string;
  details: unknown;
  created_at: Date;
}

export async function appendJobExecutionLog(
  database: DbClient,
  jobExecutionId: number,
  step: string,
  level: "info" | "warning" | "error",
  message: string,
  details?: unknown
): Promise<void> {
  await database.query(
    `
    insert into job_execution_logs (job_execution_id, step, level, message, details)
    values ($1, $2, $3, $4, $5)
  `,
    [jobExecutionId, step, level, message, details !== undefined ? JSON.stringify(details) : null]
  );
}

export async function listJobExecutionLogs(database: DbClient, jobExecutionId: number): Promise<JobExecutionLog[]> {
  const result = await database.query<JobExecutionLog>(
    "select * from job_execution_logs where job_execution_id = $1 order by created_at asc",
    [jobExecutionId]
  );
  return result.rows;
}

export const taskExecutionSchema = z.object({
  id: z.number(),
  task_id: z.number(),
  trigger_type: executionTriggerTypeSchema,
  scheduled_at: z.date().nullable(),
  started_at: z.date().nullable(),
  finished_at: z.date().nullable(),
  status: executionStatusSchema,
  total_jobs: z.number(),
  completed_jobs: z.number(),
  failed_jobs: z.number(),
  message: z.string().nullable(),
  created_at: z.date()
});

export type TaskExecution = z.infer<typeof taskExecutionSchema>;

export interface CreateTaskExecutionInput {
  task_id: number;
  trigger_type: ExecutionTriggerType;
  scheduled_at?: Date | null;
  total_jobs: number;
}

export async function createTaskExecution(database: Database, input: CreateTaskExecutionInput): Promise<TaskExecution> {
  const result = await database.query<TaskExecution>(
    `
    insert into task_executions (task_id, trigger_type, scheduled_at, started_at, status, total_jobs)
    values ($1, $2, $3, now(), 'running', $4)
    returning *
  `,
    [input.task_id, input.trigger_type, input.scheduled_at ?? null, input.total_jobs]
  );
  return result.rows[0];
}

export interface UpdateTaskExecutionInput {
  status: ExecutionStatus;
  finished_at?: Date;
  completed_jobs?: number;
  failed_jobs?: number;
  message?: string | null;
}

export async function updateTaskExecution(database: DbClient, id: number, patch: UpdateTaskExecutionInput): Promise<void> {
  await database.query(
    `
    update task_executions set
      status = $2,
      finished_at = coalesce($3, finished_at),
      completed_jobs = coalesce($4, completed_jobs),
      failed_jobs = coalesce($5, failed_jobs),
      message = coalesce($6, message)
    where id = $1
  `,
    [id, patch.status, patch.finished_at ?? null, patch.completed_jobs ?? null, patch.failed_jobs ?? null, patch.message ?? null]
  );
}

export async function listTaskExecutions(database: DbClient, taskId?: number): Promise<TaskExecution[]> {
  const result = taskId
    ? await database.query<TaskExecution>(
        "select * from task_executions where task_id = $1 order by created_at desc limit 200",
        [taskId]
      )
    : await database.query<TaskExecution>("select * from task_executions order by created_at desc limit 200");
  return result.rows;
}

export async function getTaskExecutionById(database: DbClient, id: number): Promise<TaskExecution | null> {
  const result = await database.query<TaskExecution>("select * from task_executions where id = $1", [id]);
  return result.rows[0] ?? null;
}
