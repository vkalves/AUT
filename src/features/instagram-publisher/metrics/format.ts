const integer = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const compactNumber = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
const percentage = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 1 });

export const number = (value: number) => integer.format(value);
export const orDash = (value: number | null | undefined) =>
  value === null || value === undefined ? "—" : number(value);
export const signed = (value: number) => `${value >= 0 ? "+" : ""}${number(value)}`;
export const percent = (value: number | null | undefined) =>
  value === null || value === undefined ? "—" : percentage.format(value);
const onePlace = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
/** Diferença entre duas taxas, em pontos percentuais. */
export const percentPoints = (value: number) => `${onePlace.format(value * 100)} p.p.`;
/** Para eixos: inteiro até 9.999, depois "12 mil", "1,3 mi". */
export const compact = (value: number) =>
  Math.abs(value) < 10_000 ? integer.format(value) : compactNumber.format(value);

export function safeLink(url: string | null | undefined) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}
