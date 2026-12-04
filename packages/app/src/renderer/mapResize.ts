/** Drag the bars above or below a map to change its height. The map never exceeds 1000px. */

export const MAP_HEIGHT_DEFAULT = 320;
export const MAP_HEIGHT_MIN = 220;
export const MAP_HEIGHT_MAX = 1000;
/** Same box as the default message image thumbnail, landscape. */
export const MAP_THUMB_WIDTH = 160;
export const MAP_THUMB_HEIGHT = 108;

export function mapResizeHeight(
  startHeight: number,
  startY: number,
  currentY: number,
  min = MAP_HEIGHT_MIN,
  max = MAP_HEIGHT_MAX,
  fromTop = false,
): number {
  const delta = fromTop ? startY - currentY : currentY - startY;
  return Math.round(Math.min(max, Math.max(min, startHeight + delta)));
}

export function attachMapResize(
  handle: HTMLElement,
  target: HTMLElement,
  onChange?: () => void,
  fromTop = false,
): void {
  let startY = 0;
  let startHeight = 0;

  const onMove = (event: PointerEvent): void => {
    target.style.height = `${mapResizeHeight(startHeight, startY, event.clientY, MAP_HEIGHT_MIN, MAP_HEIGHT_MAX, fromTop)}px`;
    onChange?.();
  };

  const onUp = (event: PointerEvent): void => {
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    handle.removeEventListener("pointermove", onMove);
    handle.removeEventListener("pointerup", onUp);
    handle.removeEventListener("pointercancel", onUp);
  };

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    startY = event.clientY;
    startHeight = target.getBoundingClientRect().height;
    handle.setPointerCapture(event.pointerId);
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  });
}