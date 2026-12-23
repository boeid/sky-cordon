/** Shows a blocking, plain-text error message over the whole app. Used when start-up or rendering fails. */
export function showFatalError(title: string, detail: string): void {
  let panel = document.getElementById('fatal-error');
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'fatal-error';
    panel.setAttribute('role', 'alert');
    document.body.appendChild(panel);
  }
  const heading = document.createElement('h1');
  heading.textContent = title;
  const body = document.createElement('p');
  body.textContent = detail;
  panel.replaceChildren(heading, body);
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
