import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { CandleZoneChart } from "./CandleZoneChart.tsx";
import { eventBarOpenTimeMs } from "./chart-model.ts";
import { loadSnapshots, type LoadedSnapshots } from "./api.ts";
import "./style.css";

function utc(timeMs: number | null): string {
  return timeMs === null ? "unavailable" : new Date(timeMs).toISOString();
}

function App() {
  const [loaded, setLoaded] = useState<LoadedSnapshots | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setLoading(true);
    setError(null);
    try {
      const result = await loadSnapshots(request.signal);
      if (!request.signal.aborted) setLoaded(result);
    } catch (failure) {
      if (!request.signal.aborted) {
        setLoaded(null);
        setError(String(failure));
      }
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => requestRef.current?.abort();
  }, [refresh]);

  const candles = loaded?.candles.candles ?? [];
  const projection = loaded?.kind === "coherent" ? loaded.zones.projection : null;
  const events = projection?.status === "ready" ? projection.events : [];
  const firstOpen = candles[0]?.openTimeMs ?? Number.MAX_SAFE_INTEGER;
  const lastOpen = candles.at(-1)?.openTimeMs ?? -1;
  const shownEvents = events.filter((event) => {
    const barOpen = eventBarOpenTimeMs(event.effectiveCloseTimeMs);
    return barOpen >= firstOpen && barOpen <= lastOpen;
  });

  return (
    <main className="terminal">
      <header className="terminal-header">
        <div>
          <p className="eyebrow">Atlas Terminal · local research</p>
          <h1>BTCUSDT <span>/ 1h</span></h1>
          <p>Binance Spot · UTC · committed candles</p>
        </div>
        <button type="button" onClick={() => void refresh()} disabled={loading}>Refresh snapshot</button>
      </header>

      {loading && <p role="status" className="notice">Loading local snapshots…</p>}
      {error && <p role="alert" className="notice error">Local API unavailable: {error}</p>}
      {loaded && (
        <>
          <section className="status-row" aria-label="Data status">
            <span>Series quality: <strong>{loaded.candles.quality?.status ?? "unavailable"}</strong></span>
            <span>Verified close: <strong>{utc(loaded.candles.quality?.lastVerifiedCloseTimeMs ?? null)}</strong></span>
            <span>Projection: <strong>{projection?.status ?? "changing"}</strong></span>
            <span>Generation: <strong>{projection?.generation ?? "unavailable"}</strong></span>
            <span>Sequence: <strong>{loaded.candles.lastEventSequence}</strong></span>
          </section>

          {loaded.kind === "changing" && (
            <p role="status" className="notice">Data changed during loading. Candles are shown; zone overlays are unavailable. Refresh to retry.</p>
          )}
          {projection?.status === "warming" && (
            <p role="status" className="notice">Analysis warming up. No current zone projection is available yet.</p>
          )}
          {projection?.status === "rebuilding" && (
            <p role="status" className="notice">Analysis rebuilding. Previous-generation zones are hidden until publication completes.</p>
          )}
          {candles.length === 0 && <p role="status" className="notice">No committed candles are available.</p>}

          <div className="research-layout">
            <section className="chart-panel" aria-label="Candles and zone geometry">
              <h2>Committed candle chart</h2>
              <p className="panel-meta">{candles.length} closed bars · zone markers use the close when each event became knowable</p>
              <CandleZoneChart candles={candles} events={events} />
            </section>
            <aside className="event-panel" aria-label="Zone event details">
              <h2>Zone events</h2>
              <p className="panel-meta">Pivot and effective close are separate UTC times.</p>
              {projection?.status === "ready" && shownEvents.length === 0 && <p>No events in the loaded candle window.</p>}
              {projection?.status !== "ready" && <p>Events unavailable while analysis is {projection?.status ?? "changing"}.</p>}
              {shownEvents.length > 0 && (
                <ol className="event-list">
                  {shownEvents.map((event) => (
                    <li key={event.eventKey} data-event-open-ms={eventBarOpenTimeMs(event.effectiveCloseTimeMs)}>
                      <strong>{event.identity.side} · {event.action}</strong>
                      <span>Band {event.lower}–{event.upper} USDT</span>
                      <span>Pivot: {utc(event.identity.pivotOpenTimeMs)}</span>
                      <span>Known at close: {utc(event.effectiveCloseTimeMs)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </aside>
          </div>

          <section className="preview-panel" aria-label="Unverified preview">
            <h2>Unverified preview</h2>
            {loaded.candles.preview ? (
              <p>{utc(loaded.candles.preview.openTimeMs)} · O {loaded.candles.preview.open} · H {loaded.candles.preview.high} · L {loaded.candles.preview.low} · C {loaded.candles.preview.close}. This candle is excluded from analysis.</p>
            ) : <p>No provisional candle in this snapshot.</p>}
          </section>
        </>
      )}

      <footer className="attribution">
        TradingView Lightweight Charts™ · Copyright (с) 2025 TradingView, Inc. <a href="https://www.tradingview.com/">TradingView</a>
      </footer>
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");
createRoot(root).render(<App />);
