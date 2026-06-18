import prisma from '@/lib/prisma';
import type { QueryFilters } from '@/lib/types';

export interface PerformanceStatsResult {
  lcp: number;
  inp: number;
  cls: number;
  fcp: number;
  ttfb: number;
  count: number;
}

export async function getPerformanceStats(...args: [websiteId: string, filters: QueryFilters]) {
  const [websiteId, filters] = args;
  const { rawQuery, parseFilters } = prisma;
  const { filterQuery, joinSessionQuery, cohortQuery, queryParams } = parseFilters({
    ...filters,
    websiteId,
  });

  // SQLite has no `percentile_cont(...) within group (...)` ordered-set aggregate.
  // Pull the raw metric columns and compute the 75th percentile in JS.
  const rows: { lcp: number | null; inp: number | null; cls: number | null; fcp: number | null; ttfb: number | null }[] =
    await rawQuery(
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
      queryParams,
    );

  if (rows.length === 0) {
    return { lcp: 0, inp: 0, cls: 0, fcp: 0, ttfb: 0, count: 0 };
  }

  return {
    lcp: percentile(rows.map(r => r.lcp)),
    inp: percentile(rows.map(r => r.inp)),
    cls: percentile(rows.map(r => r.cls)),
    fcp: percentile(rows.map(r => r.fcp)),
    ttfb: percentile(rows.map(r => r.ttfb)),
    count: rows.length,
  };
}

function percentile(values: (number | null | undefined)[], p = 0.75): number {
  const sorted = values
    .filter((v): v is number => typeof v === 'number' && !Number.isNaN(v))
    .sort((a, b) => a - b);

  if (sorted.length === 0) return 0;

  // Nearest-rank percentile (matches the meaning of Postgres `percentile_cont`
  // closely enough for display purposes; not interpolated).
  const idx = Math.min(sorted.length - 1, Math.floor(p * sorted.length));
  return sorted[idx];
}
