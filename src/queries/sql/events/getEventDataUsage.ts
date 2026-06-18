import { notImplemented } from '@/lib/db';

// Event-data usage across multiple websites is a cloud-mode (ClickHouse) feature.
// Not implemented on the relational/SQLite backend.
export function getEventDataUsage(..._args: [websiteIds: string[], filters: any]) {
  return notImplemented();
}
