// A foliate view whose pointer goes on and off a highlight, as view.js does it:
// the page's cursor and the view's state change, then the view says so.
export const createHoverView = (annotationHovered = false) => {
  const doc = document.implementation.createHTMLDocument();
  const view = Object.assign(new EventTarget(), {
    annotationHovered,
    renderer: { getContents: () => [{ doc }] },
    hover: (hovered: boolean) => {
      doc.body.style.cursor = hovered ? 'pointer' : '';
      view.annotationHovered = hovered;
      view.dispatchEvent(new CustomEvent('hover-annotation'));
    },
  });
  doc.body.style.cursor = annotationHovered ? 'pointer' : '';
  return view;
};
