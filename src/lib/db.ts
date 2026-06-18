export const PRISMA = 'prisma';

// Fixes issue with converting bigint values
BigInt.prototype.toJSON = function () {
  return Number(this);
};

export async function runQuery(queries: any) {
  return queries[PRISMA]();
}

export function notImplemented() {
  throw new Error('Not implemented.');
}
