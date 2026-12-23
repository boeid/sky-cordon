/**
 * Stops browser gestures that make no sense in a full-screen game: the
 * long-press / right-click context menu, text selection and image dragging.
 * (Scrolling, pinch-zoom of the page and overscroll are disabled in CSS and
 * in the viewport meta tag.)
 */
export function installInputGuards(target: Document = document): void {
  const prevent = (event: Event): void => {
    event.preventDefault();
  };
  target.addEventListener('contextmenu', prevent);
  target.addEventListener('selectstart', prevent);
  target.addEventListener('dragstart', prevent);
}
