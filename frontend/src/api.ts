export interface StatusResponse {
  ok: boolean;
  appId: string;
  outputDir: string;
}

export interface QlikHealthResponse {
  ok: boolean;
  appId: string;
  engineVersion: string;
}

export interface ExtractionRun {
  id?: number;
  app_id?: string;
  kind?: string;
  status?: string;
  output_file?: string | null;
  error_message?: string | null;
  created_at?: string;
}

export interface ExtractionResponse {
  ok: boolean;
  status: "success" | "error";
  data: {
    appId: string;
    kind: "catalog";
    outputFile: string;
    objectCount: number;
    extractedAt: string;
  };
}

export type ReportStatus = "draft" | "mapping" | "valid" | "published" | "disabled";

export interface Report {
  id: number;
  name: string;
  slug: string;
  description: string | null;
  connection_id: number;
  app_id: number;
  active_template_version_id: number | null;
  status: ReportStatus;
  default_page_size: number | null;
  retain_raw_json: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  published_at: string | null;
}

export interface ReportTemplateVersion {
  id: number;
  report_id: number;
  version: number;
  template_name: string;
  original_file_name: string;
  original_json: unknown;
  canonical_json: unknown;
  schema_version: number;
  validation_errors: Array<{ path: string; message: string }> | null;
  is_legacy: boolean;
  sha256: string;
  created_at: string;
}

export interface ReportDetail extends Report {
  activeTemplateVersion: ReportTemplateVersion | null;
}

export interface CreateReportInput {
  name: string;
  description?: string;
  connection_id: number;
  app_id: number;
  default_page_size?: number;
  retain_raw_json?: boolean;
}

export interface TemplateUploadResult {
  ok: boolean;
  reportId: number;
  fileName: string;
  version: number;
  tagCount: number;
}

export interface ValidateReportResult {
  ok: boolean;
  reportId: number;
  templateVersion: number;
  valid: boolean;
  tags: ReportTag[];
  errors: Array<{ tag: string; message: string }>;
  note: string;
}

export type TagSourceType = "application" | "field" | "dimension" | "measure" | "expression";
export type TagStatus = "pending" | "configured" | "invalid" | "stale";

export interface MeasureFormat {
  type: "currency" | "percentage" | "number";
  currency?: string;
  scale?: "fraction" | "percent";
}

export interface ReportTag {
  id: number;
  template_version_id: number;
  tag: string;
  occurrence_count: number;
  first_json_path: string;
  template_order: number;
  source_type: TagSourceType | null;
  source_id: string | null;
  source_label: string | null;
  source_library_id: string | null;
  source_expression: string | null;
  source_format: MeasureFormat | null;
  sort_order: number | null;
  group_name: string | null;
  status: TagStatus;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export type UpdateTagInput =
  | { sourceType: "application"; sourceId: string; sortOrder?: number | null; groupName?: string | null }
  | { sourceType: "field"; sourceId: string; sortOrder?: number | null; groupName?: string | null }
  | { sourceType: "dimension"; sourceLibraryId: string; sortOrder?: number | null; groupName?: string | null }
  | { sourceType: "measure"; sourceLibraryId: string; format?: MeasureFormat; sortOrder?: number | null; groupName?: string | null }
  | { sourceType: "expression"; sourceExpression: string; sortOrder?: number | null; groupName?: string | null };

export interface ListReportTagsResult {
  ok: boolean;
  reportId: number;
  templateVersionId: number;
  allowExpressionTags: boolean;
  tags: ReportTag[];
}

export async function listReportTags(reportId: number): Promise<ListReportTagsResult> {
  return request<ListReportTagsResult>(`/reports/${reportId}/tags`);
}

export async function getReportTag(reportId: number, tagId: number): Promise<ReportTag> {
  const response = await request<{ ok: boolean; data: ReportTag }>(`/reports/${reportId}/tags/${tagId}`);
  return response.data;
}

export async function updateReportTag(reportId: number, tagId: number, input: UpdateTagInput): Promise<ReportTag> {
  const response = await request<{ ok: boolean; data: ReportTag }>(`/reports/${reportId}/tags/${tagId}`, {
    method: "PUT",
    body: JSON.stringify(input)
  });
  return response.data;
}

export function validateReportTags(reportId: number): Promise<ValidateReportResult> {
  return request<ValidateReportResult>(`/reports/${reportId}/tags/validate`, { method: "POST" });
}

export async function previewExpression(reportId: number, tagId: number, expression: string): Promise<{ qNum: number | null; qText: string }> {
  const response = await request<{ ok: boolean; data: { qNum: number | null; qText: string } }>(
    `/reports/${reportId}/tags/${tagId}/preview-expression`,
    { method: "POST", body: JSON.stringify({ expression }) }
  );
  return response.data;
}

export interface CatalogField {
  id: string;
  name: string;
}

export interface CatalogDimension {
  qLibraryId: string;
  title: string;
  description: string | null;
  tags: string[];
}

export interface CatalogMeasure {
  qLibraryId: string;
  title: string;
  description: string | null;
  tags: string[];
  numFormat: Record<string, unknown> | null;
}

export interface CatalogApplicationValue {
  id: string;
  label: string;
}

export async function getCatalogFields(appId: number, q?: string): Promise<CatalogField[]> {
  const response = await request<{ ok: boolean; data: CatalogField[] }>(`/apps/${appId}/catalog/fields${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  return response.data;
}

export async function getCatalogDimensions(appId: number, q?: string): Promise<CatalogDimension[]> {
  const response = await request<{ ok: boolean; data: CatalogDimension[] }>(`/apps/${appId}/catalog/dimensions${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  return response.data;
}

export async function getCatalogMeasures(appId: number, q?: string): Promise<CatalogMeasure[]> {
  const response = await request<{ ok: boolean; data: CatalogMeasure[] }>(`/apps/${appId}/catalog/measures${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  return response.data;
}

export async function getCatalogApplicationValues(appId: number): Promise<CatalogApplicationValue[]> {
  const response = await request<{ ok: boolean; data: CatalogApplicationValue[] }>(`/apps/${appId}/catalog/application-values`);
  return response.data;
}

const apiBase = import.meta.env.VITE_API_BASE_URL ?? "/api";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiBase}${path}`, {
    ...init,
    headers: {
      // Só manda Content-Type: application/json quando há corpo de fato —
      // com corpo vazio (ex.: DELETE sem payload), o Fastify recusa com 400
      // "Body cannot be empty when content-type is set to 'application/json'".
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers
    }
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error ?? `Falha HTTP ${response.status}`);
  }

  return response.json() as Promise<T>;
}

export function getStatus(): Promise<StatusResponse> {
  return request<StatusResponse>("/status");
}

export function getQlikHealth(): Promise<QlikHealthResponse> {
  return request<QlikHealthResponse>("/qlik/health");
}

export function startExtraction(): Promise<ExtractionResponse> {
  return request<ExtractionResponse>("/extractions", {
    method: "POST",
    body: JSON.stringify({ kind: "catalog" })
  });
}

export async function getRuns(): Promise<ExtractionRun[]> {
  const response = await request<{ ok: boolean; data: ExtractionRun[] }>("/extractions");
  return response.data;
}

export async function listReports(): Promise<Report[]> {
  const response = await request<{ ok: boolean; data: Report[] }>("/reports");
  return response.data;
}

export interface DeleteReportResult {
  status: "deleted" | "disabled";
  message: string;
  // Presente só quando status === "disabled": os Jobs que impediram a
  // exclusão — o operador decide se quer excluí-los junto (cascade: true).
  blockingJobs?: Array<{ id: number; name: string }>;
}

export async function deleteReport(id: number, options?: { cascade?: boolean }): Promise<DeleteReportResult> {
  const query = options?.cascade ? "?cascade=true" : "";
  return request(`/reports/${id}${query}`, { method: "DELETE" });
}

export async function getReport(id: number): Promise<ReportDetail> {
  const response = await request<{ ok: boolean; data: ReportDetail }>(`/reports/${id}`);
  return response.data;
}

export async function createReport(input: CreateReportInput): Promise<Report> {
  const response = await request<{ ok: boolean; data: Report }>("/reports", {
    method: "POST",
    body: JSON.stringify(input)
  });
  return response.data;
}

export async function updateReport(id: number, patch: Partial<CreateReportInput>): Promise<Report> {
  const response = await request<{ ok: boolean; data: Report }>(`/reports/${id}`, {
    method: "PUT",
    body: JSON.stringify(patch)
  });
  return response.data;
}

export async function uploadTemplateFile(reportId: number, file: File): Promise<TemplateUploadResult> {
  const formData = new FormData();
  formData.append("file", file);
  const response = await fetch(`${apiBase}/reports/${reportId}/templates`, {
    method: "POST",
    body: formData
  });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error ?? `Falha HTTP ${response.status}`);
  }
  return body as TemplateUploadResult;
}

export async function pasteTemplateJson(reportId: number, templateJson: unknown): Promise<TemplateUploadResult> {
  return request<TemplateUploadResult>(`/reports/${reportId}/templates`, {
    method: "POST",
    body: JSON.stringify(templateJson)
  });
}

export function validateReport(reportId: number): Promise<ValidateReportResult> {
  return request<ValidateReportResult>(`/reports/${reportId}/validate`, { method: "POST" });
}

export interface PreviewReportResult {
  ok: boolean;
  data: unknown;
  rowCount: number;
}

// Prévia completa da extração (correio.md §27): roda a mesma resolução do
// /execute contra o Qlik real, mas não persiste nada — só leitura.
export function previewReportExtraction(reportId: number): Promise<PreviewReportResult> {
  return request<PreviewReportResult>(`/reports/${reportId}/preview`, { method: "POST" });
}

export interface ConnectionSummary {
  id: number;
  name: string;
  host: string;
  port: number;
  virtual_proxy: string | null;
  cert_path: string;
  server_name: string;
  user_directory: string;
  user_id: string;
  enabled: boolean;
  last_test_status: "success" | "error" | null;
  last_tested_at: string | null;
}

export async function listConnections(): Promise<ConnectionSummary[]> {
  const response = await request<{ ok: boolean; data: ConnectionSummary[] }>("/connections");
  return response.data;
}

export interface ConnectionInput {
  name: string;
  connection_type: "qlik_local" | "qlik_cloud";
  host: string;
  port: number;
  virtual_proxy?: string | null;
  cert_path: string;
  key_path?: string | null;
  ca_path?: string | null;
  server_name: string;
  user_directory: string;
  user_id: string;
}

export async function createConnection(input: ConnectionInput): Promise<ConnectionSummary> {
  const response = await request<{ ok: boolean; data: ConnectionSummary }>("/connections", {
    method: "POST",
    body: JSON.stringify(input)
  });
  return response.data;
}

export async function updateConnection(id: number, input: Partial<ConnectionInput>): Promise<ConnectionSummary> {
  const response = await request<{ ok: boolean; data: ConnectionSummary }>(`/connections/${id}`, {
    method: "PUT",
    body: JSON.stringify(input)
  });
  return response.data;
}

export async function testConnection(id: number): Promise<{ ok: boolean; message?: string; error?: string }> {
  const response = await fetch(`${apiBase}/connections/${id}/test`, { method: "POST" });
  return response.json();
}

export interface AppSummary {
  id: number;
  connection_id: number;
  qlik_app_id: string;
  name: string;
  enabled: boolean;
}

export async function listAppsByConnection(connectionId: number): Promise<AppSummary[]> {
  const response = await request<{ ok: boolean; data: AppSummary[] }>(`/connections/${connectionId}/apps`);
  return response.data;
}

export async function addApp(connectionId: number, qlikAppId: string): Promise<AppSummary> {
  const response = await request<{ ok: boolean; data: AppSummary }>(`/connections/${connectionId}/apps`, {
    method: "POST",
    body: JSON.stringify({ qlik_app_id: qlikAppId })
  });
  return response.data;
}

export async function removeApp(id: number): Promise<{ ok: boolean; status: "deleted" | "disabled"; message: string }> {
  const response = await fetch(`${apiBase}/apps/${id}`, { method: "DELETE" });
  return response.json();
}

// ---------------------------------------------------------------------------
// Jobs, Tasks e Histórico de Execuções (correio.md módulos 2-4).
// ---------------------------------------------------------------------------

export type JobStatus = "active" | "inactive";
export type JobDestinationType = "file" | "postgres" | "file_and_postgres";
export type JobPersistStrategy = "append" | "replace" | "upsert";
export type JobConcurrencyPolicy = "reject" | "queue" | "allow";
export type JobParameterValueMode = "fixed" | "manual" | "computed";
export type JobParameterComputedKind =
  | "current_date"
  | "previous_day"
  | "first_day_of_month"
  | "last_day_of_month"
  | "previous_month";

export interface JobParameter {
  id: number;
  job_id: number;
  field_name: string;
  value_mode: JobParameterValueMode;
  fixed_value: string | null;
  computed_kind: JobParameterComputedKind | null;
  sort_order: number;
}

export interface Job {
  id: number;
  name: string;
  description: string | null;
  report_id: number;
  status: JobStatus;
  destination_type: JobDestinationType;
  output_filename_mode: "default" | "custom";
  output_filename: string | null;
  output_directory: string | null;
  protect_output_file: boolean;
  key_event_check_expression: string | null;
  pg_schema: string | null;
  pg_table: string | null;
  pg_persist_strategy: JobPersistStrategy | null;
  pg_upsert_keys: string[] | null;
  pg_batch_size: number;
  max_retries: number;
  retry_interval_ms: number;
  timeout_ms: number;
  concurrency_policy: JobConcurrencyPolicy;
  created_at: string;
  updated_at: string;
}

export interface JobListItem extends Job {
  report_name: string;
  app_name: string | null;
  last_execution_status: string | null;
  last_execution_at: string | null;
}

export interface JobDetail extends Job {
  parameters: JobParameter[];
}

export interface CreateJobInput {
  name: string;
  description?: string | null;
  reportId: number;
  status?: JobStatus;
  destinationType?: JobDestinationType;
  outputFilenameMode?: "default" | "custom";
  outputFilename?: string | null;
  outputDirectory?: string | null;
  protectOutputFile?: boolean;
  keyEventCheckExpression?: string | null;
  pgSchema?: string | null;
  pgTable?: string | null;
  pgPersistStrategy?: JobPersistStrategy | null;
  pgUpsertKeys?: string[] | null;
  pgBatchSize?: number;
  maxRetries?: number;
  retryIntervalMs?: number;
  timeoutMs?: number;
  concurrencyPolicy?: JobConcurrencyPolicy;
  parameters?: Array<{
    fieldName: string;
    valueMode: JobParameterValueMode;
    fixedValue?: string | null;
    computedKind?: JobParameterComputedKind | null;
    sortOrder?: number;
  }>;
}

export async function listJobs(): Promise<JobListItem[]> {
  const response = await request<{ ok: boolean; data: JobListItem[] }>("/jobs");
  return response.data;
}

export async function getJob(id: number): Promise<JobDetail> {
  const response = await request<{ ok: boolean; data: JobDetail }>(`/jobs/${id}`);
  return response.data;
}

export async function createJob(input: CreateJobInput): Promise<Job> {
  const response = await request<{ ok: boolean; data: Job }>("/jobs", { method: "POST", body: JSON.stringify(input) });
  return response.data;
}

export async function updateJob(id: number, input: Partial<CreateJobInput>): Promise<Job> {
  const response = await request<{ ok: boolean; data: Job }>(`/jobs/${id}`, { method: "PUT", body: JSON.stringify(input) });
  return response.data;
}

export async function setJobStatus(id: number, status: JobStatus): Promise<Job> {
  const response = await request<{ ok: boolean; data: Job }>(`/jobs/${id}/status`, {
    method: "PUT",
    body: JSON.stringify({ status })
  });
  return response.data;
}

export async function duplicateJob(id: number): Promise<Job> {
  const response = await request<{ ok: boolean; data: Job }>(`/jobs/${id}/duplicate`, { method: "POST" });
  return response.data;
}

export async function deleteJob(id: number): Promise<{ ok: boolean; status: "deleted" | "disabled"; message: string }> {
  const response = await fetch(`${apiBase}/jobs/${id}`, { method: "DELETE" });
  return response.json();
}

export interface JobExecution {
  id: number;
  task_execution_id: number | null;
  job_id: number;
  report_id: number;
  started_by: string | null;
  trigger_type: "manual" | "scheduled";
  parameters_resolved: unknown;
  status: string;
  started_at: string | null;
  finished_at: string | null;
  rows_read: number | null;
  rows_transformed: number | null;
  rows_written: number | null;
  rows_rejected: number | null;
  output_file: string | null;
  pg_destination: string | null;
  attempt_number: number;
  error_message: string | null;
  result_summary: string | null;
  created_at: string;
}

export async function executeJob(
  id: number,
  manualOverrides?: Record<string, string | string[]>
): Promise<JobExecution> {
  const response = await request<{ ok: boolean; data: JobExecution }>(`/jobs/${id}/execute`, {
    method: "POST",
    body: JSON.stringify(manualOverrides ? { manualOverrides } : {})
  });
  return response.data;
}

export type TaskStatus = "active" | "paused" | "inactive";
export type TaskTriggerType = "manual" | "datetime" | "interval" | "daily" | "weekly" | "monthly" | "cron" | "after_task";
export type TaskExecutionMode = "sequential" | "parallel";
export type TaskFailurePolicy = "stop_on_error" | "continue_on_error";

export interface Task {
  id: number;
  name: string;
  description: string | null;
  status: TaskStatus;
  trigger_type: TaskTriggerType;
  timezone: string;
  starts_at: string | null;
  ends_at: string | null;
  interval_seconds: number | null;
  days_of_week: number[] | null;
  time_of_day: string | null;
  cron_expression: string | null;
  execution_mode: TaskExecutionMode;
  failure_policy: TaskFailurePolicy;
  after_task_id: number | null;
  run_on_parent_failure: boolean;
  next_run_at: string | null;
  last_run_at: string | null;
  last_run_status: string | null;
}

export interface TaskJobRow {
  id: number;
  task_id: number;
  job_id: number;
  sort_order: number;
  job_name: string;
  report_id: number;
}

export interface TaskDetail extends Task {
  jobs: TaskJobRow[];
}

export interface CreateTaskInput {
  name: string;
  description?: string | null;
  status?: TaskStatus;
  triggerType: TaskTriggerType;
  timezone?: string;
  startsAt?: string | null;
  endsAt?: string | null;
  intervalSeconds?: number | null;
  daysOfWeek?: number[] | null;
  timeOfDay?: string | null;
  cronExpression?: string | null;
  executionMode?: TaskExecutionMode;
  failurePolicy?: TaskFailurePolicy;
  afterTaskId?: number | null;
  runOnParentFailure?: boolean;
  jobIds?: number[];
}

export async function listTasks(): Promise<Task[]> {
  const response = await request<{ ok: boolean; data: Task[] }>("/tasks");
  return response.data;
}

export async function getTask(id: number): Promise<TaskDetail> {
  const response = await request<{ ok: boolean; data: TaskDetail }>(`/tasks/${id}`);
  return response.data;
}

export async function createTask(input: CreateTaskInput): Promise<Task> {
  const response = await request<{ ok: boolean; data: Task }>("/tasks", { method: "POST", body: JSON.stringify(input) });
  return response.data;
}

export async function updateTask(id: number, input: Partial<CreateTaskInput>): Promise<Task> {
  const response = await request<{ ok: boolean; data: Task }>(`/tasks/${id}`, { method: "PUT", body: JSON.stringify(input) });
  return response.data;
}

export async function setTaskStatus(id: number, status: TaskStatus): Promise<Task> {
  const response = await request<{ ok: boolean; data: Task }>(`/tasks/${id}/status`, {
    method: "PUT",
    body: JSON.stringify({ status })
  });
  return response.data;
}

export async function deleteTask(id: number): Promise<{ ok: boolean; status: "deleted" | "disabled"; message: string }> {
  const response = await fetch(`${apiBase}/tasks/${id}`, { method: "DELETE" });
  return response.json();
}

export interface TaskExecution {
  id: number;
  task_id: number;
  trigger_type: "manual" | "scheduled";
  scheduled_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  status: string;
  total_jobs: number;
  completed_jobs: number;
  failed_jobs: number;
  message: string | null;
  created_at: string;
}

export async function executeTask(id: number): Promise<TaskExecution | null> {
  const response = await request<{ ok: boolean; data: TaskExecution | null }>(`/tasks/${id}/execute`, { method: "POST" });
  return response.data;
}

export async function listTaskExecutions(taskId?: number): Promise<TaskExecution[]> {
  const query = taskId ? `?taskId=${taskId}` : "";
  const response = await request<{ ok: boolean; data: TaskExecution[] }>(`/task-executions${query}`);
  return response.data;
}

export async function getTaskExecution(id: number): Promise<TaskExecution> {
  const response = await request<{ ok: boolean; data: TaskExecution }>(`/task-executions/${id}`);
  return response.data;
}

export interface JobExecutionLog {
  id: number;
  step: string;
  level: "info" | "warning" | "error";
  message: string;
  created_at: string;
}

export interface JobExecutionDetail extends JobExecution {
  logs: JobExecutionLog[];
}

/** Linha da listagem de Histórico — já vem com os nomes resolvidos (a tela não faz mais lookups à parte por Job/Report/Aplicação). */
export interface JobExecutionListRow extends JobExecution {
  job_name: string;
  report_name: string;
  app_name: string | null;
}

export interface JobExecutionFilters {
  jobId?: number;
  reportId?: number;
  appId?: number;
  taskId?: number;
  status?: string;
  triggerType?: "manual" | "scheduled";
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface JobExecutionPage {
  rows: JobExecutionListRow[];
  total: number;
  page: number;
  pageSize: number;
}

export async function listJobExecutions(filters: JobExecutionFilters = {}): Promise<JobExecutionPage> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const query = params.toString();
  const response = await request<{ ok: boolean; data: JobExecutionListRow[]; total: number; page: number; pageSize: number }>(
    `/job-executions${query ? `?${query}` : ""}`
  );
  return { rows: response.data, total: response.total, page: response.page, pageSize: response.pageSize };
}

export async function getJobExecution(id: number): Promise<JobExecutionDetail> {
  const response = await request<{ ok: boolean; data: JobExecutionDetail }>(`/job-executions/${id}`);
  return response.data;
}
