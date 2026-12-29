/**
 * The app logo asset for this build: the monochrome e-ink artwork on devices
 * detected as e-ink hardware (the same gate as the launcher icon), the color
 * icon everywhere else.
 */
export const getAppIconSrc = (isEink?: boolean) => (isEink ? '/icon-eink.png' : '/icon.png');
