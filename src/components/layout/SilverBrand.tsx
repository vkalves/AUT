/** The Avança logo; compact shows only the king. */
export function SilverBrand({ compact = false }: { compact?: boolean }) {
  return <span className={`silver-brand avanca-brand${compact ? " is-compact" : ""}`}>
    <img src={`/branding/${compact ? "avanca-simbolo" : "avanca-logo"}.png`} alt="avança" width={compact ? 338 : 1636} height={458} />
  </span>;
}
