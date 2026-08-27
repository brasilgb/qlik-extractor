import { BrowserRouter, Routes, Route } from "react-router-dom";
import { ConfigurationPage } from "./ConfigurationPage";
import { DashboardPage } from "./DashboardPage";
import { ExecutionHistoryPage } from "./ExecutionHistoryPage";
import { JobEditPage } from "./JobEditPage";
import { JobsPage } from "./JobsPage";
import { Layout } from "./Layout";
import { NewReportPage } from "./NewReportPage";
import { ReportsPage } from "./ReportsPage";
import { ReportDetailPage } from "./ReportDetailPage";
import { TagsPage } from "./TagsPage";
import { TaskEditPage } from "./TaskEditPage";
import { TemplatesPage } from "./TemplatesPage";
import { TasksPage } from "./TasksPage";
import "./index.css";

// O app pode ser servido sob um subcaminho (ex.: /qlik-extractor/) atrás do
// nginx do host. O Vite grava esse mesmo valor usado no build (VITE_BASE_PATH)
// em import.meta.env, então usamos aqui para que o React Router monte as
// rotas relativas ao subcaminho correto em vez de assumir a raiz do domínio.
const basename = (import.meta.env.VITE_BASE_PATH ?? "/").replace(/\/$/, "") || "/";

export function App() {
  return (
    <BrowserRouter basename={basename}>
      <Routes>
        <Route path="/" element={<Layout />}>
          <Route index element={<DashboardPage />} />
          <Route path="templates" element={<TemplatesPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="reports/new" element={<NewReportPage />} />
          <Route path="reports/:id" element={<ReportDetailPage />} />
          <Route path="reports/:id/tags" element={<TagsPage />} />
          <Route path="jobs" element={<JobsPage />} />
          <Route path="jobs/new" element={<JobEditPage />} />
          <Route path="jobs/:id" element={<JobEditPage />} />
          <Route path="tasks" element={<TasksPage />} />
          <Route path="tasks/new" element={<TaskEditPage />} />
          <Route path="tasks/:id" element={<TaskEditPage />} />
          <Route path="history" element={<ExecutionHistoryPage />} />
          <Route path="settings" element={<ConfigurationPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
