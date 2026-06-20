import {
  EMAIL_DOMAINS,
  LLM_DOMAINS,
  PAID_AD_PARAMS,
  SEARCH_DOMAINS,
  SHOPPING_DOMAINS,
  SOCIAL_DOMAINS,
  VIDEO_DOMAINS,
} from '@/lib/constants';
import prisma from '@/lib/prisma';
import type { QueryFilters } from '@/lib/types';

const FUNCTION_NAME = 'getChannelExpandedMetrics';

export interface ChannelExpandedMetricsParameters {
  limit?: number | string;
  offset?: number | string;
}

export interface ChannelExpandedMetricsData {
  name: string;
  pageviews: number;
  visitors: number;
  visits: number;
  bounces: number;
  totaltime: number;
}

export async function getChannelExpandedMetrics(
  ...args: [websiteId: string, filters?: QueryFilters]
): Promise<ChannelExpandedMetricsData[]> {
  const [websiteId, filters] = args;
  const { rawQuery, parseFilters, getTimestampDiffSQL } = prisma;
  const { queryParams, filterQuery, joinSessionQuery, cohortQuery, excludeBounceQuery, dateQuery } =
    parseFilters({
      ...filters,
      websiteId,
    });

  return rawQuery(
    `
      WITH prefix AS (
        select case when website_event.utm_medium LIKE 'p%' OR
            website_event.utm_medium LIKE '%ppc%' OR
            website_event.utm_medium LIKE '%retargeting%' OR
            website_event.utm_medium LIKE '%paid%' then 'paid' else 'organic' end prefix,
            website_event.referrer_domain,
            website_event.url_query,
            website_event.utm_medium,
            website_event.utm_source,
            website_event.session_id,
            website_event.visit_id,
            website_event.hostname,
            website_event.event_id,
            website_event.created_at
        from website_event
        ${cohortQuery}
        ${excludeBounceQuery}
        ${joinSessionQuery}
        where website_event.website_id = {{websiteId}}
          and website_event.event_type NOT IN (2, 5)
          ${dateQuery}
          ${filterQuery}),

      channels as (
        select case
            when referrer_domain = '' and url_query = '' then 'direct'
            when ${toLikeClause('url_query', PAID_AD_PARAMS)} then 'paidAds'
            when ${toLikeClause('utm_medium', ['referral', 'app', 'link'])} then 'referral'
            when utm_medium like '%affiliate%' then 'affiliate'
            when utm_medium like '%sms%' or utm_source like '%sms%' then 'sms'
            when ${toLikeClause('referrer_domain', LLM_DOMAINS)} then 'llm'
            when ${toLikeClause('referrer_domain', SEARCH_DOMAINS)} or utm_medium like '%organic%' then (prefix || 'Search')
            when ${toLikeClause('referrer_domain', SOCIAL_DOMAINS)} then (prefix || 'Social')
            when ${toLikeClause('referrer_domain', EMAIL_DOMAINS)} or utm_medium like '%mail%' then 'email'
            when ${toLikeClause('referrer_domain', SHOPPING_DOMAINS)} or utm_medium like '%shop%' then (prefix || 'Shopping')
            when ${toLikeClause('referrer_domain', VIDEO_DOMAINS)} or utm_medium like '%video%' then (prefix || 'Video')
            when referrer_domain != case when hostname like 'www.%' then substr(hostname, 5) else hostname end and referrer_domain != '' then 'referral'
            else '' end as "name",
            session_id,
            visit_id,
            event_id,
            created_at
        from prefix),

      visit_channels as (
        select
          session_id,
          visit_id,
          coalesce(nullif(name, ''), 'direct') as "name"
        from (
          select
            name,
            session_id,
            visit_id,
            row_number() over (
              partition by session_id, visit_id
              order by case when name != '' then 0 else 1 end, created_at, event_id
            ) as row_num
          from channels
        ) as ranked_channels
        where row_num = 1),

      visit_stats as (
        select
          session_id,
          visit_id,
          count(*) as c,
          min(created_at) as min_time,
          max(created_at) as max_time
        from prefix
        group by session_id, visit_id)

      select
        visit_channels.name,
        sum(visit_stats.c) as "pageviews",
        count(distinct visit_stats.session_id) as "visitors",
        count(distinct visit_stats.visit_id) as "visits",
        sum(case when visit_stats.c = 1 then 1 else 0 end) as "bounces",
        sum(${getTimestampDiffSQL('visit_stats.min_time', 'visit_stats.max_time')}) as "totaltime"
      from visit_stats
      join visit_channels
        on visit_channels.session_id = visit_stats.session_id
        and visit_channels.visit_id = visit_stats.visit_id
      group by visit_channels.name
      order by visitors desc, visits desc
      `,
    queryParams,
    FUNCTION_NAME,
  ).then(results => results.map(item => ({ ...item, y: Number(item.y) })));
}

function toLikeClause(column: string, arr: string[]) {
  // SQLite `like` is case-insensitive for ASCII by default, matching Postgres `ilike`.
  return arr.map(val => `${column} like '%${val.replace(/'/g, "''")}%'`).join(' OR\n  ');
}
