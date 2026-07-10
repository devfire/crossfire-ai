import { Navigate, Route, Routes } from "react-router-dom";
import { SetupPage } from "./pages/SetupPage";
import { LivePage } from "./pages/LivePage";

export function App() {
  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">CX</span>
          <div>
            <strong>Crossfire AI</strong>
            <div className="muted small">Debate assistant · live round stack</div>
          </div>
        </div>
        <div className="muted small">FE ⇌ API (decoupled) · Amplify-ready</div>
      </header>
      <main className="main">
        <Routes>
          <Route path="/" element={<SetupPage />} />
          <Route path="/rounds/:id" element={<LivePage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
