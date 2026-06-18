import { SESSION_COLUMNS } from '@/lib/constants';
import prisma from '@/lib/prisma';
import type { QueryFilters } from '@/lib/types';
import type { PerformanceParameters } from './getPerformance';

export interface PerformanceMetricsData {
  name: string;
  p50: number;
  p75: number;
  p95: number;
  count: number;
}

export async function getPerformanceMetrics(
  ...args: [
    websiteId: string,
    parameters: PerformanceParameters,
    filters: QueryFilters,
    column: string,
    limit?: number,
  ]
) {
  const [websiteId, parameters, filters, column, limit] = args;
  const { startDate, endDate, metric = 'lcp' } = parameters;
  const { rawQuery, parseFilters } = prisma;
  const { filterQuery, joinSessionQuery, cohortQuery, queryParams } = parseFilters(
    { ...filters, websiteId },
    { joinSession: SESSION_COLUMNS.includes(column) },
  );

  // SQLite has no `percentile_cont(...) within group (...)` aggregate.
  // Pull raw (name, metric) rows and compute percentiles per group in JS.
  const rows: { name: string; metric: number | null }[] = await rawQuery(
    `
    select ${column} as "name", ${metric} as "metric"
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

  const groups = new Map<string, number[]>();
  for (const row of rows) {
    if (row.name == null || row.metric == null || row.metric === undefined) continue;
    if (!groups.has(row.name)) groups.set(row.name, []);
    groups.get(row.name)?.push(Number(row.metric));
  }

  const result: PerformanceMetricsData[] = [];
  for (const [name, values] of groups) {
    result.push({
      name,
      p50: percentile(values, 0.5),
      p75: percentile(values, 0.75),
      p95: percentile(values, 0.95),
      // Intentional: `count` reflects the sample size used for the percentiles
      // (rows with a non-null value for the selected metric). The previous
      // Postgres implementation used `count(*)`, which included rows where the
      // metric was null and therefore exceeded the percentile sample size.
      // Kept as-is after the SQLite migration review; document if surfaced.
      count: values.length,
    });
  }

  result.sort((a, b) => b.p75 - a.p75);
  return limit ? result.slice(0, limit) : result;
}

// Nearest-rank percentile (lower rank). Postgres' `percentile_cont` would
// linearly interpolate between adjacent ranks; on small samples the values
// can differ. See getPerformance.ts for the longer rationale.
function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(p * sorted.length));
  return sorted[idx];
}
