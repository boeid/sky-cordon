/**
 * Fetches a JSON file that may legitimately be absent (an optional bundled data set).
 *
 * Resolves `undefined` when the file is missing: an HTTP error status, a failed
 * request (how an Android asset loader reports a missing asset), or an HTML
 * answer (how single-page dev servers answer unknown paths).
 * Rejects only when the file exists but is not valid JSON.
 */
export async function fetchOptionalJson(url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { credentials: 'omit' });
  } catch {
    return undefined;
  }
  if (!response.ok) {
    return undefined;
  }
  if ((response.headers.get('content-type') ?? '').includes('text/html')) {
    return undefined;
  }
  const parsed: unknown = await response.json();
  return parsed;
}
