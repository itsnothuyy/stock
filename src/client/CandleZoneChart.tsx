import { useEffect, useMemo, useRef, useState } from "react";
import {
  CandlestickSeries, createChart, createSeriesMarkers,
  type IChartApi, type ISeriesApi, type ISeriesMarkersPluginApi, type Time,
} from "lightweight-charts";
import type { Candle, ZoneEvent } from "./api.ts";
import { chartBands, chartCandles, chartMarkers, chartTime, type ZoneBand } from "./chart-model.ts";

interface Props {
  candles: Candle[];
  events: ZoneEvent[];
}

interface BandRect {
  band: ZoneBand;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ChartHandle {
  chart: IChartApi;
  series: ISeriesApi<"Candlestick">;
  markers: ISeriesMarkersPluginApi<Time>;
  redraw: () => void;
}

export function CandleZoneChart({ candles, events }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<ChartHandle | null>(null);
  const bandsRef = useRef<ZoneBand[]>([]);
  const [rects, setRects] = useState<BandRect[]>([]);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const bands = useMemo(() => chartBands(events, candles), [events, candles]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const chart = createChart(element, {
      width: Math.max(320, element.clientWidth), height: Math.max(340, element.clientHeight),
      layout: { background: { color: "#111c2d" }, textColor: "#cbd5e1" },
      grid: { vertLines: { color: "#243149" }, horzLines: { color: "#243149" } },
      timeScale: { timeVisible: true, secondsVisible: false, borderColor: "#475569" },
      rightPriceScale: { borderColor: "#475569" },
      localization: { locale: "en-US" },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#34d399", downColor: "#fb7185",
      borderUpColor: "#34d399", borderDownColor: "#fb7185",
      wickUpColor: "#34d399", wickDownColor: "#fb7185",
    });
    const markers = createSeriesMarkers(series, []);
    let frame = 0;
    const redraw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const plotWidth = chart.timeScale().width();
        const plotHeight = chart.panes()[0]?.getHeight() ?? element.clientHeight;
        const next: BandRect[] = [];
        for (const band of bandsRef.current) {
          const startX = chart.timeScale().timeToCoordinate(chartTime(band.startOpenTimeMs));
          const endX = chart.timeScale().timeToCoordinate(chartTime(band.endOpenTimeMs));
          const upperY = series.priceToCoordinate(band.upper);
          const lowerY = series.priceToCoordinate(band.lower);
          if (startX === null || endX === null || upperY === null || lowerY === null) continue;
          const x = Math.max(0, Math.min(plotWidth, startX - 4));
          const right = Math.max(0, Math.min(plotWidth, endX + 4));
          const y = Math.max(0, Math.min(plotHeight, Math.min(upperY, lowerY)));
          const bottom = Math.max(0, Math.min(plotHeight, Math.max(upperY, lowerY)));
          if (right <= x || bottom <= y) continue;
          next.push({ band, x, y, width: right - x, height: bottom - y });
        }
        setRects(next);
        setSize({ width: element.clientWidth, height: element.clientHeight });
      });
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(redraw);
    chart.timeScale().subscribeSizeChange(redraw);
    const observer = new ResizeObserver(() => {
      chart.resize(Math.max(320, element.clientWidth), Math.max(340, element.clientHeight));
      redraw();
    });
    observer.observe(element);
    handleRef.current = { chart, series, markers, redraw };
    redraw();
    return () => {
      observer.disconnect();
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(redraw);
      chart.timeScale().unsubscribeSizeChange(redraw);
      cancelAnimationFrame(frame);
      handleRef.current = null;
      chart.remove();
    };
  }, []);

  useEffect(() => {
    const handle = handleRef.current;
    if (!handle) return;
    bandsRef.current = bands;
    handle.series.setData(chartCandles(candles));
    handle.markers.setMarkers(chartMarkers(events, candles));
    if (candles.length) handle.chart.timeScale().fitContent();
    handle.redraw();
  }, [candles, events, bands]);

  return (
    <div className="chart-frame" aria-label="Committed BTCUSDT one-hour candlestick chart">
      <div className="chart-surface" ref={containerRef} data-testid="candlestick-chart" />
      <svg className="zone-overlay" width={size.width} height={size.height} aria-hidden="true">
        {rects.map(({ band, x, y, width, height }) => (
          <rect key={band.key} x={x} y={y} width={width} height={height}
            data-zone-phase={band.phase} data-zone-side={band.side}
            data-start-open-ms={band.startOpenTimeMs} data-end-open-ms={band.endOpenTimeMs}
            className={`zone-band ${band.side} ${band.phase}`}>
            <title>{`${band.side} ${band.phase}: ${band.lower}–${band.upper}`}</title>
          </rect>
        ))}
      </svg>
    </div>
  );
}
