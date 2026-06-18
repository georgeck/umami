import { notImplemented } from '@/lib/db';

// Event usage across multiple websites is a cloud-mode (ClickHouse) feature.
// Not implemented on the relational/SQLite backend.
export function getEventUsage(..._args: [websiteIds: string[], filters: any]) {
  return notImplemented();
}
