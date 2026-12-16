import { useState } from 'react';
import { posterInitial } from '../lib/media-helpers';

/**
 * An artwork tile with a graceful fallback (issue #172): renders the
 * proxied media-server image when the DTO carries one, and the initial
 * tile — the library's original look (#42) — when it doesn't, or when the
 * image fails to load (media server down, image removed mid-session). The
 * failure is tracked per URL, so navigating to a row with different
 * artwork retries instead of inheriting the previous row's failure.
 */
export function ArtworkImage({
  src,
  name,
  fallbackClassName,
  imageClassName = 'h-full w-full object-cover',
}: {
  src: string | null;
  /** The row's display name — the fallback tile's initial and the alt text. */
  name: string;
  /** The initial-tile classes the call site already renders. */
  fallbackClassName: string;
  /** Sizing classes for the image branch; the default fills its box. */
  imageClassName?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (src === null || failedSrc === src) {
    return (
      <div className={fallbackClassName} aria-hidden="true">
        {posterInitial(name)}
      </div>
    );
  }
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      className={imageClassName}
      onError={() => setFailedSrc(src)}
    />
  );
}