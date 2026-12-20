import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ArtworkImage } from './ArtworkImage';

const FALLBACK_CLASS = 'fallback-tile-classes';
const ARTWORK_SRC = '/api/v1/media-servers/items/mi-1/artwork';

describe('ArtworkImage (issue #172)', () => {
  it('renders the initial tile when the row carries no artwork', () => {
    render(<ArtworkImage src={null} name="The Beatels" fallbackClassName={FALLBACK_CLASS} />);

    expect(screen.getByText('T')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });

  it('renders the proxied image as a decorative element when there is one', () => {
    render(<ArtworkImage src={ARTWORK_SRC} name="Akon" fallbackClassName={FALLBACK_CLASS} />);

    const image = document.querySelector('img');
    expect(image).not.toBeNull();
    expect(image).toHaveAttribute('src', ARTWORK_SRC);
    // Decorative: the row's name text is right beside it, so the image
    // must not double-announce.
    expect(image).toHaveAttribute('alt', '');
    expect(image).toHaveAttribute('loading', 'lazy');
    expect(screen.queryByText('A')).not.toBeInTheDocument();
  });

  it('falls back to the initial tile when the image fails to load', () => {
    render(<ArtworkImage src={ARTWORK_SRC} name="Akon" fallbackClassName={FALLBACK_CLASS} />);

    const image = document.querySelector('img');
    expect(image).not.toBeNull();
    fireEvent.error(image as Element);

    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText('A')).toBeInTheDocument();
  });

  it('retries a different artwork URL instead of inheriting the previous failure', () => {
    const { rerender } = render(
      <ArtworkImage src="/api/v1/media-servers/items/mi-1/artwork" name="Akon" fallbackClassName={FALLBACK_CLASS} />,
    );
    fireEvent.error(document.querySelector('img') as Element);
    expect(screen.getByText('A')).toBeInTheDocument();

    rerender(
      <ArtworkImage src="/api/v1/media-servers/items/mi-2/artwork" name="AFI" fallbackClassName={FALLBACK_CLASS} />,
    );
    expect(document.querySelector('img')).not.toBeNull();
    expect(screen.queryByText('A')).not.toBeInTheDocument();
  });
});

describe('ArtworkImage placeholder downgrade (issue #192)', () => {
  const COVER_SRC = 'https://covers.openlibrary.org/a/olid/OL16567501A-M.jpg';

  /**
   * jsdom never decodes images, so the load-event tests stub the natural
   * dimensions the real responses carry (live-verified: the photo-less
   * answer is a 1×1 GIF; an M-size author photo is 180×228).
   */
  function stubNaturalSize(image: Element, width: number, height: number): void {
    Object.defineProperty(image, 'naturalWidth', { configurable: true, value: width });
    Object.defineProperty(image, 'naturalHeight', { configurable: true, value: height });
  }

  it('downgrades a source placeholder to the initial tile on load', () => {
    render(<ArtworkImage src={COVER_SRC} name="Akon" fallbackClassName={FALLBACK_CLASS} />);

    const image = document.querySelector('img');
    expect(image).not.toBeNull();
    stubNaturalSize(image as Element, 1, 1);
    fireEvent.load(image as Element);

    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText('A')).toBeInTheDocument();
  });

  it('keeps a real photo mounted when it loads', () => {
    render(<ArtworkImage src={COVER_SRC} name="Akon" fallbackClassName={FALLBACK_CLASS} />);

    const image = document.querySelector('img');
    expect(image).not.toBeNull();
    stubNaturalSize(image as Element, 180, 228);
    fireEvent.load(image as Element);

    expect(document.querySelector('img')).not.toBeNull();
    expect(screen.queryByText('A')).not.toBeInTheDocument();
  });
});