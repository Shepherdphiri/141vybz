import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, BarChart3 } from 'lucide-react';
import { api } from '../lib/api';
import type { AnalyticsSummary } from '../types/radio';

interface AnalyticsPanelProps {
  token: string;
}

function formatSeconds(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

function formatShortTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

const DistributionCard: React.FC<{
  title: string;
  items: Array<{ label: string; count: number; percentage: number }>;
  emptyText: string;
}> = ({ title, items, emptyText }) => (
  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 p-5 space-y-4">
    <h3 className="font-display text-sm font-semibold text-zinc-950 dark:text-zinc-50">
      {title}
    </h3>
    {items.length === 0 ? (
      <p className="text-xs text-zinc-500 dark:text-zinc-400 py-4">{emptyText}</p>
    ) : (
      <div className="space-y-3">
        {items.map((item) => (
          <div key={item.label} className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-zinc-700 dark:text-zinc-300 truncate pr-2">{item.label}</span>
              <span className="font-mono tabular-nums text-zinc-500 dark:text-zinc-400 shrink-0">
                {item.count} ({item.percentage}%)
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
              <div
                className="h-full bg-amber-500 rounded-full"
                style={{ width: `${Math.max(4, item.percentage)}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    )}
  </div>
);

export const AnalyticsPanel: React.FC<AnalyticsPanelProps> = ({ token }) => {
  const [data, setData] = useState<AnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getAnalytics(token);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load analytics');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    load();
    const id = window.setInterval(load, 15000);
    return () => clearInterval(id);
  }, [load]);

  if (loading && !data) {
    return (
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 p-8 text-center">
        <p className="text-sm text-zinc-500 dark:text-zinc-400">Loading real-time station analytics...</p>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-600 dark:text-red-400">
        {error}
      </div>
    );
  }

  if (!data) return null;

  const maxSeriesListeners = Math.max(
    1,
    ...data.performanceSeries.map((p) => p.concurrentListeners)
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-lg font-semibold text-zinc-950 dark:text-zinc-50">
            Listener Demographics &amp; Stream Performance
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Live metrics aggregated directly from connected sessions and broadcast history
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {/* 4-Column KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Concurrent Listeners', value: String(data.concurrentListeners), sub: `Peak today: ${data.peakListenersToday}` },
          { label: 'Total Sessions', value: String(data.totalSessions), sub: 'Recorded connections' },
          { label: 'Avg Listen Time', value: formatSeconds(data.avgListenDurationSec), sub: 'Across active & past' },
          {
            label: 'Stream Latency',
            value: data.avgLatencyMs > 0 ? `${data.avgLatencyMs} ms` : '—',
            sub: data.currentBitrateKbps > 0 ? `${data.currentBitrateKbps} kbps active` : 'Stream offline',
          },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 p-5"
          >
            <p className="text-xs text-zinc-500 dark:text-zinc-400">{kpi.label}</p>
            <p className="font-display text-2xl font-bold font-mono tabular-nums text-zinc-950 dark:text-zinc-50 mt-1">
              {kpi.value}
            </p>
            <p className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400 mt-1">
              {kpi.sub}
            </p>
          </div>
        ))}
      </div>

      {/* Stream Performance Timeline */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold text-zinc-950 dark:text-zinc-50">
            Stream Performance &amp; Concurrency
          </h3>
          <span className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
            {data.performanceSeries.length} samples
          </span>
        </div>

        {data.performanceSeries.length === 0 ? (
          <div className="py-10 text-center space-y-2">
            <BarChart3 className="w-6 h-6 text-zinc-400 mx-auto" />
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Performance samples are recorded every 15 seconds during active listener sessions or live broadcasts.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="h-36 flex items-end gap-1.5 pt-4 border-b border-zinc-200 dark:border-zinc-800 pb-2">
              {data.performanceSeries.map((pt, idx) => {
                const hPct = Math.max(8, Math.round((pt.concurrentListeners / maxSeriesListeners) * 100));
                return (
                  <div
                    key={`${pt.timestamp}-${idx}`}
                    title={`${formatShortTime(pt.timestamp)} · ${pt.concurrentListeners} listeners · ${pt.avgLatencyMs} ms`}
                    className="flex-1 bg-amber-500/80 hover:bg-amber-400 rounded-t-sm transition-colors min-w-[4px]"
                    style={{ height: `${hPct}%` }}
                  />
                );
              })}
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
              <span>{formatShortTime(data.performanceSeries[0].timestamp)}</span>
              <span>{formatShortTime(data.performanceSeries[data.performanceSeries.length - 1].timestamp)}</span>
            </div>
          </div>
        )}
      </div>

      {/* Listener Demographics Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <DistributionCard
          title="Device Breakdown"
          items={data.demographics.devices}
          emptyText="Device telemetry will appear as listeners connect."
        />
        <DistributionCard
          title="Regions & Timezones"
          items={data.demographics.regions.length > 0 ? data.demographics.regions : data.demographics.timezones}
          emptyText="Regional data populates from connected listener sessions."
        />
        <DistributionCard
          title="Age Demographics"
          items={data.demographics.ageGroups}
          emptyText="Populates when listeners submit optional Listener Check-in."
        />
      </div>

      {/* Broadcast History Table */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
          <h3 className="font-display text-sm font-semibold text-zinc-950 dark:text-zinc-50">
            Recent Broadcast Sessions
          </h3>
        </div>
        {data.recentBroadcasts.length === 0 ? (
          <p className="p-6 text-xs text-zinc-500 dark:text-zinc-400">
            No broadcast sessions logged yet. Start a live stream or media broadcast in the Broadcast Desk.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                <tr>
                  <th className="py-3 px-5 font-medium">Program</th>
                  <th className="py-3 px-4 font-medium">Host</th>
                  <th className="py-3 px-4 font-medium">Mode</th>
                  <th className="py-3 px-4 font-medium text-right">Peak Listeners</th>
                  <th className="py-3 px-4 font-medium text-right">Avg Latency</th>
                  <th className="py-3 px-5 font-medium text-right">Started</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {data.recentBroadcasts.map((rec) => (
                  <tr key={rec.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900">
                    <td className="py-3 px-5 font-medium text-zinc-900 dark:text-zinc-100">{rec.title}</td>
                    <td className="py-3 px-4 text-zinc-600 dark:text-zinc-400">{rec.host}</td>
                    <td className="py-3 px-4 font-mono text-zinc-600 dark:text-zinc-400">{rec.mode}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                      {rec.peakListeners}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                      {rec.avgLatencyMs > 0 ? `${rec.avgLatencyMs} ms` : '—'}
                    </td>
                    <td className="py-3 px-5 text-right font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                      {formatShortTime(rec.startedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
