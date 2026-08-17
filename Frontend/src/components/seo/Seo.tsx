import { Helmet } from 'react-helmet-async'
import { branding } from '@/config/branding'

interface SeoProps {
  readonly title: string
  readonly description: string
  readonly path: string
  readonly noIndex?: boolean
  /** Set false only for the homepage, whose title already leads with the brand name — appending " | VerTrade" again would duplicate it. */
  readonly appendBrand?: boolean
  /** A single JSON-LD node, or an array when a page genuinely needs more than one (e.g. Article + BreadcrumbList) — rendered as one JSON-LD array in a single script tag, never as duplicate script tags. */
  readonly structuredData?: Record<string, unknown> | Record<string, unknown>[]
}

/** Every public page renders this once — the single place page metadata is assembled, so titles/descriptions/canonicals/OG tags stay consistent without copy-pasting `<Helmet>` blocks everywhere. */
export function Seo({
  title,
  description,
  path,
  noIndex = false,
  appendBrand = true,
  structuredData,
}: SeoProps) {
  const fullTitle = appendBrand ? `${title} | ${branding.name}` : title
  const canonical = `${branding.url}${path}`

  return (
    <Helmet>
      <title>{fullTitle}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={canonical} />
      {noIndex && <meta name="robots" content="noindex, nofollow" />}

      <meta property="og:type" content="website" />
      <meta property="og:site_name" content={branding.name} />
      <meta property="og:title" content={fullTitle} />
      <meta property="og:description" content={description} />
      <meta property="og:url" content={canonical} />
      <meta property="og:image" content={`${branding.url}${branding.socialImage}`} />

      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:site" content={branding.twitterHandle} />
      <meta name="twitter:title" content={fullTitle} />
      <meta name="twitter:description" content={description} />
      <meta name="twitter:image" content={`${branding.url}${branding.socialImage}`} />

      {structuredData && (
        <script type="application/ld+json">{JSON.stringify(structuredData)}</script>
      )}
    </Helmet>
  )
}
