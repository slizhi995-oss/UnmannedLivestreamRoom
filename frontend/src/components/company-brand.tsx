import { COMPANY_LOGO_URL, COMPANY_NAME } from '@/lib/brand'

type BrandVariant = 'full' | 'compact' | 'product'

export function CompanyBrand({ variant = 'full' }: { variant?: BrandVariant }) {
  if (variant === 'full') return <img className="company-lockup" src={COMPANY_LOGO_URL} alt={COMPANY_NAME} width={3005} height={220} />

  return <span className={variant === 'product' ? 'company-brand-product' : 'company-brand-compact'} title={COMPANY_NAME}>
    <svg className="company-brand-symbol" viewBox="0 0 304 220" aria-hidden="true" focusable="false">
      <image href={COMPANY_LOGO_URL} width={3005} height={220} />
    </svg>
    {variant === 'product' ? <>
      <span className="company-brand-short-name">江和云</span>
      <span className="company-brand-product-name">AI直播</span>
    </> : <span className="company-brand-name">
      <span>江和云智能科技</span>
      <span>（四川）有限公司</span>
    </span>}
  </span>
}
