import { useEffect, useRef, useState, type FC, type ComponentProps } from 'react';
import { Marker } from 'react-leaflet';
import L from 'leaflet';

type GlidingMarkerProps = Omit<ComponentProps<typeof Marker>, 'position'> & {
  position: [number, number];
};

/** Jumps larger than this (first fix, GPS loss) snap instead of sliding across the map. */
const SNAP_METERS = 2000;

/**
 * Marker that glides to each new position over roughly the time since the previous
 * update, so a live bus moves smoothly instead of jumping every few seconds.
 */
export const GlidingMarker: FC<GlidingMarkerProps> = ({ position, children, ...rest }) => {
  const markerRef = useRef<L.Marker | null>(null);
  // Leaflet owns the position after the first render; updates are animated below
  const [initialPosition] = useState(position);
  const lastUpdateRef = useRef(0);
  const [lat, lng] = position;

  useEffect(() => {
    const marker = markerRef.current;
    if (!marker) return;
    const from = marker.getLatLng();
    const to = L.latLng(lat, lng);
    const now = performance.now();
    const gap = lastUpdateRef.current ? now - lastUpdateRef.current : 0;
    lastUpdateRef.current = now;

    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!gap || reduceMotion || from.distanceTo(to) > SNAP_METERS) {
      marker.setLatLng(to);
      return;
    }

    // Finish just before the next update is due, so a new update never cancels an unfinished glide
    const duration = Math.min(4500, Math.max(500, gap * 0.85));
    let frame = 0;
    const step = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - now) / duration));
      marker.setLatLng([from.lat + (to.lat - from.lat) * k, from.lng + (to.lng - from.lng) * k]);
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    // Browsers pause animation frames in background tabs; still end at the right place
    const settle = window.setTimeout(() => {
      cancelAnimationFrame(frame);
      marker.setLatLng(to);
    }, duration + 100);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(settle);
    };
  }, [lat, lng]);

  return (
    <Marker ref={markerRef} position={initialPosition} {...rest}>
      {children}
    </Marker>
  );
};
