import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

function App() {
  const [service, setService] = useState("checking");

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/health", { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<{ sqlite: string }>;
      })
      .then((health) => setService(health.sqlite))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setService(`unavailable: ${String(error)}`);
      });
    return () => controller.abort();
  }, []);

  return (
    <main>
      <h1>Atlas Terminal</h1>
      <p>BTCUSDT / 1h vertical slice scaffold</p>
      <p>Local service and SQLite: {service}</p>
      <p>Candles, zones, and chart will be added in later tasks.</p>
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");
createRoot(root).render(<App />);
