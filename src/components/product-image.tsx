"use client";

import { useState } from "react";

/**
 * Product image from Shopify's CDN. If the image can't be loaded (deleted media, offline), a neutral tile is
 * shown instead of the browser's broken-image icon.
 */
export function ProductImage({ src, alt, className }: { src: string; alt: string; className: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className={`${className} block bg-fog`} role="img" aria-label={alt || "Image unavailable"} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} className={className} loading="lazy" onError={() => setFailed(true)} />;
}
