// The API gateway refuses a request whose line and headers pass 10 KB, and
// `.in()` puts every value in the URL: long lists must go in several requests.
export function chunks<T>(values: readonly T[], size = 100): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < values.length; i += size) result.push(values.slice(i, i + size));
  return result;
}
