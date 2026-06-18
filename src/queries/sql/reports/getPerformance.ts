import prisma from '@/lib/prisma';
import type { QueryFilters } from '@/lib/types';

export interface PerformanceParameters {
  startDate: Date;
  endDate: Date;
  unit: string;
  timezone: string;
  metric: string;
}

export interface PerformanceResult {
  chart: { t: string; p50: number; p75: number; p95: number }[];
  summary: {
    lcp: { p50: number; p75: number; p95: number };
    inp: { p50: number; p75: number; p95: number };
    cls: { p50: number; p75: number; p95: number };
    fcp: { p50: number; p75: number; p95: number };
    ttfb: { p50: number; p75: number; p95: number };
    count: number;
  };
}

export async function getPerformance(
  ...args: [websiteId: string, parameters: PerformanceParameters, filters: QueryFilters]
) {
  const [websiteId, parameters, filters] = args;
  const { startDate, endDate, unit = 'day', timezone = 'utc', metric = 'lcp' } = parameters;
  const { getDateSQL, rawQuery, parseFilters } = prisma;
  const { filterQuery, joinSessionQuery, cohortQuery, queryParams } = parseFilters({
    ...filters,
    websiteId,
  });

  // SQLite has no `percentile_cont(...) within group (...)` ordered-set aggregate.
  // Pull raw (bucket, metric) rows and compute percentiles per bucket in JS.
  const rows: { t: string; metric: number | null }[] = await rawQuery(
    `
    select
      ${getDateSQL('created_at', unit, timezone)} t,
      ${metric} as "metric"
    from website_event
    ${cohortQuery}
    ${joinSessionQuery}
    where website_event.website_id = {{websiteId}}
      and website_event.event_type = 5
      and website_event.created_at between {{startDate}} and {{endDate}}
      ${filterQuery}
    `,
    { ...queryParams, startDate, endDate },
  );

  const buckets = new Map<string, number[]>();
  for (const row of rows) {
    if (row.metric == null || row.metric === undefined) continue;
    if (!buckets.has(row.t)) buckets.set(row.t, []);
    buckets.get(row.t)?.push(Number(row.metric));
  }

  const chart = Array.from(buckets.entries())
    .map(([t, values]) => ({
      t,
      p50: percentile(values, 0.5),
      p75: percentile(values, 0.75),
      p95: percentile(values, 0.95),
    }))
    .sort((a, b) => (a.t < b.t ? -1 : 1));

  // Summary: aggregate all rows regardless of bucket, per-metric.
  const summaryRows: {
    lcp: number | null;
    inp: number | null;
    cls: number | null;
    fcp: number | null;
    ttfb: number | null;
  }[] = await rawQuery(
    `
    select lcp, inp, cls, fcp, ttfb
    from website_event
    ${cohortQuery}
    ${joinSessionQuery}
    where website_event.website_id = {{websiteId}}
      and website_event.event_type = 5
      and website_event.created_at between {{startDate}} and {{endDate}}
      ${filterQuery}
    `,
    { ...queryParams, startDate, endDate },
  );

  const summary = {
    lcp: triplet(summaryRows.map(r => r.lcp)),
    inp: triplet(summaryRows.map(r => r.inp)),
    cls: triplet(summaryRows.map(r => r.cls)),
    fcp: triplet(summaryRows.map(r => r.fcp)),
    ttfb: triplet(summaryRows.map(r => r.ttfb)),
    count: summaryRows.length,
  };

  return { chart, summary };
}

function triplet(values: (number | null | undefined)[]) {
  const nums = values.filter((v): v is number => typeof v === 'number' && !Number.isNaN(v));
  return {
    p50: percentile(nums, 0.5),
    p75: percentile(nums, 0.75),
    p95: percentile(nums, 0.95),
  };
}

// SQLite has no `percentile_cont(...) within group (...)` aggregate, so we pull
// raw metric rows and compute percentiles in JS. The algorithm is nearest-rank
// (lower), not linear interpolation like Postgres' `percentile_cont`. For
// small samples the two can differ materially at p95; document this in release
// notes if customers compare values across the migration.
function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(p * sorted.length));
  return sorted[idx];
}
