import { useIsSampleData } from '../lib/data-mode';

export const COINGECKO_API_URL =
  'https://www.coingecko.com/en/api/?utm_source=between-bells&utm_medium=referral';

interface DataCreditProps {
  /** Other sources shown in the same block, so their data is never credited to CoinGecko. */
  others?: string;
  align?: 'left' | 'right';
  className?: string;
}

/**
 * CoinGecko attribution placed next to every data set that comes from the CoinGecko API, worded
 * as CoinGecko's attribution guide asks ("Powered by CoinGecko API", linked to the API page).
 */
export function DataCredit({ others, align = 'right', className = '' }: DataCreditProps) {
  const sample = useIsSampleData();
  return (
    <p
      className={`font-mono-tabular mt-2 text-[10.5px] leading-relaxed ${
        align === 'right' ? 'sm:text-right' : ''
      } ${className}`}
      style={{ color: 'var(--ink-muted)' }}
    >
      {sample ? (
        <>Sample data, generated locally in the shape of CoinGecko API data</>
      ) : (
        <>
          Powered by{' '}
          <a
            href={COINGECKO_API_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
            style={{ color: 'var(--ink)' }}
          >
            CoinGecko API
          </a>
        </>
      )}
      {others && !sample ? <span> · {others}</span> : null}
    </p>
  );
}
