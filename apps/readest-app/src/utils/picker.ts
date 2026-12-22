// `:open` is unknown to engines without the in-page picker (WebKit), where
// `matches` throws; their popup is OS-drawn and takes the keys itself.
export const isPickerOpen = (select: Element) => {
  try {
    return select.matches(':open');
  } catch {
    return false;
  }
};
