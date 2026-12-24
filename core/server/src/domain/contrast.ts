/** Relative luminance of a #rrggbb colour, as WCAG 2 defines it. */
function luminance(color: string): number {
  const [red, green, blue] = [1, 3, 5].map((start) => {
    const channel = Number.parseInt(color.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** Contrast ratio between two #rrggbb colours, from 1 to 21. */
export function contrastRatio(first: string, second: string): number {
  const [high, low] = [luminance(first), luminance(second)].sort((a, b) => b - a) as [
    number,
    number,
  ];
  return (high + 0.05) / (low + 0.05);
}

/** Suggests the closest shade of a colour that reaches a contrast ratio on a background. */
export function readableShade(color: string, background: string, ratio = 4.5): string {
  const target = luminance(background) > 0.18 ? 0 : 255;
  const channels = [1, 3, 5].map((start) => Number.parseInt(color.slice(start, start + 2), 16));
  for (let step = 0; step <= 20; step += 1) {
    const shade = `#${channels
      .map((channel) => Math.round(channel + ((target - channel) * step) / 20))
      .map((channel) => channel.toString(16).padStart(2, '0'))
      .join('')}`;
    if (contrastRatio(shade, background) >= ratio) return shade;
  }
  return target === 0 ? '#000000' : '#ffffff';
}
