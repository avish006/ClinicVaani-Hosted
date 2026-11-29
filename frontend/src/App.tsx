import PolicyPage, { policies, type PolicySlug } from "@/pages/PolicyPage";
import DashboardHelp from "@/pages/app/DashboardHelp";
import { Navigate, Route, Routes } from "react-router-dom";
import RegisterClinic from "@/pages/RegisterClinic";
import Landing from "@/pages/Landing";
import DashboardLayout from "@/pages/app/DashboardLayout";
import { AuthGate } from "@/components/app/AuthGate";
import Overview from "@/pages/app/Overview";
import Calls from "@/pages/app/Calls";
import Appointments from "@/pages/app/Appointments";
import Care from "@/pages/app/Care";
import Agent from "@/pages/app/Agent";
import Outbound from "@/pages/app/Outbound";
import Settings from "@/pages/app/Settings";

export default function App() {
  return (
    <Routes>
      {(Object.keys(policies) as PolicySlug[]).map(slug => <Route key={slug} path={"/" + slug} element={<PolicyPage slug={slug} />} />)}
      <Route path="/login" element={<RegisterClinic />} />
      <Route path="/register" element={<RegisterClinic />} />
      <Route path="/" element={<Landing />} />
      <Route
        path="/app"
        element={
          <AuthGate>
            <DashboardLayout />
          </AuthGate>
        }
      >
        <Route index element={<Overview />} />
        <Route path="calls" element={<Calls />} />
        <Route path="appointments" element={<Appointments />} />
        <Route path="care" element={<Care />} />
        <Route path="agent" element={<Agent />} />
        <Route path="outbound" element={<Outbound />} />
        <Route path="help" element={<DashboardHelp />} />
        <Route path="settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/app" replace />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
