import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import type { GeoJsonObject } from 'geojson';
import type { Coordinates, DevelopmentApplication, MotionRecord } from '../types';
import type { ThemeMode } from './TopNav';
import {
  appTypeLabel,
  classifyVote,
  cleanText,
  escapeHtml,
  formatDistance,
  formatNumber,
  formatTally,
  humanizeAddress,
  safeHttpUrl,
  splitMotionTitle,
  voteLabel,
} from '../utils/format';

export function isPlanningTopic(topic: string): boolean {
  return /(housing|zoning|rezoni|planning|develop|condo|apartment|multiplex|midrise)/i.test(
    topic.trim()
  );
}

interface SpatialMapProps {
  center: Coordinates;
  radiusKm: number;
  fsa: string;
  neighborhood: string;
  wardLabel: string;
  wardGeojson?: GeoJsonObject | null;
  motions: MotionRecord[];
  applications: DevelopmentApplication[];
  topic: string;
  focusedAppId: number | null;
  focusedMotionId: number | null;
  onFocusApp: (id: number | null) => void;
  onFocusMotion: (id: number | null) => void;
  theme: ThemeMode;
}

const LIGHT_BASE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}';
const LIGHT_LABELS_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}';
const DARK_BASE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}';
const DARK_LABELS_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}';
const CANVAS_ATTR =
  'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors';
const OSM_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTR =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

function voteMarkerStyle(vote: string, theme: ThemeMode, focused: boolean): L.CircleMarkerOptions {
  const cat = classifyVote(vote);
  const fill =
    cat === 'yes' ? '#10B981' : cat === 'no' ? '#EF4444' : theme === 'dark' ? '#A1A1AA' : '#71717A';
  return {
    radius: focused ? 8.5 : 6,
    fillColor: fill,
    color: focused
      ? theme === 'dark'
        ? '#FAFAFA'
        : '#09090B'
      : theme === 'dark'
        ? '#0A0A0C'
        : '#FFFFFF',
    weight: focused ? 2.5 : 1.75,
    opacity: 1,
    fillOpacity: 0.95,
  };
}

function linkedAppStyle(theme: ThemeMode, focused: boolean): L.CircleMarkerOptions {
  return theme === 'dark'
    ? {
        radius: focused ? 9 : 6.5,
        fillColor: '#3B82F6',
        color: focused ? '#FAFAFA' : '#0A0A0C',
        weight: focused ? 2.5 : 1.75,
        opacity: 1,
        fillOpacity: 0.96,
      }
    : {
        radius: focused ? 9 : 6.5,
        fillColor: '#1D4ED8',
        color: focused ? '#09090B' : '#FFFFFF',
        weight: focused ? 2.5 : 1.75,
        opacity: 1,
        fillOpacity: 0.94,
      };
}

function unlinkedAppStyle(theme: ThemeMode, focused: boolean): L.CircleMarkerOptions {
  if (focused) return linkedAppStyle(theme, true);
  return theme === 'dark'
    ? {
        radius: 4.5,
        fillColor: '#A1A1AA',
        color: '#0A0A0C',
        weight: 1.25,
        opacity: 0.9,
        fillOpacity: 0.65,
      }
    : {
        radius: 4.5,
        fillColor: '#71717A',
        color: '#FFFFFF',
        weight: 1.25,
        opacity: 0.9,
        fillOpacity: 0.65,
      };
}

export function SpatialMap({
  center,
  radiusKm,
  fsa,
  neighborhood,
  wardLabel,
  wardGeojson,
  motions,
  applications,
  topic,
  focusedAppId,
  focusedMotionId,
  onFocusApp,
  onFocusMotion,
  theme,
}: SpatialMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseTilesRef = useRef<L.LayerGroup | null>(null);
  const overlayRef = useRef<L.LayerGroup | null>(null);
  const unlinkedLayerRef = useRef<L.LayerGroup | null>(null);
  const primaryLayerRef = useRef<L.LayerGroup | null>(null);
  const circleRef = useRef<L.Circle | null>(null);

  const appMarkersRef = useRef<Map<number, { marker: L.CircleMarker; linked: boolean }>>(
    new Map()
  );
  const motionMarkersRef = useRef<Map<number, { marker: L.CircleMarker; vote: string }>>(
    new Map()
  );

  const focusedAppRef = useRef<number | null>(focusedAppId);
  const focusedMotionRef = useRef<number | null>(focusedMotionId);
  const isTeardownRef = useRef(false);
  const onFocusAppRef = useRef(onFocusApp);
  const onFocusMotionRef = useRef(onFocusMotion);
  onFocusAppRef.current = onFocusApp;
  onFocusMotionRef.current = onFocusMotion;

  const planningTopic = isPlanningTopic(topic);
  const [showUnlinked, setShowUnlinked] = useState<boolean>(() => {
    if (focusedAppId !== null) {
      const target = applications.find((a) => a.id === focusedAppId);
      if (target && !target.is_vote_linked) return true;
    }
    return planningTopic;
  });
  const [tileError, setTileError] = useState(false);

  // Sync default unlinked layer state when query topic/FSA changes
  useEffect(() => {
    if (focusedAppId !== null) {
      const target = applications.find((a) => a.id === focusedAppId);
      if (target && !target.is_vote_linked) {
        setShowUnlinked(true);
        return;
      }
    }
    setShowUnlinked(planningTopic);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topic, fsa, planningTopic]);

  // Auto-enable unlinked layer if user explicitly clicks Locate on an unlinked filing
  useEffect(() => {
    if (focusedAppId === null) return;
    const target = applications.find((a) => a.id === focusedAppId);
    if (target && !target.is_vote_linked && !showUnlinked) {
      setShowUnlinked(true);
    }
  }, [focusedAppId, applications, showUnlinked]);

  const geolocatedMotions = useMemo(
    () =>
      motions.filter(
        (m): m is MotionRecord & { lat: number; lng: number } =>
          typeof m.lat === 'number' &&
          Number.isFinite(m.lat) &&
          typeof m.lng === 'number' &&
          Number.isFinite(m.lng)
      ),
    [motions]
  );

  const linkedApps = useMemo(
    () =>
      applications.filter(
        (a) => Boolean(a.is_vote_linked) && Number.isFinite(a.lat) && Number.isFinite(a.lng)
      ),
    [applications]
  );

  const unlinkedApps = useMemo(
    () =>
      applications.filter(
        (a) => !a.is_vote_linked && Number.isFinite(a.lat) && Number.isFinite(a.lng)
      ),
    [applications]
  );

  // Initialize Leaflet map instance once
  useEffect(() => {
    isTeardownRef.current = false;
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [center.lat, center.lng],
      zoom: 14,
      zoomControl: false,
      scrollWheelZoom: false,
      zoomSnap: 0.25,
    });
    L.control.zoom({ position: 'topright' }).addTo(map);
    map.attributionControl.setPrefix(false);

    const labelPane = map.createPane('oc-labels');
    labelPane.style.zIndex = '350';
    labelPane.style.pointerEvents = 'none';

    baseTilesRef.current = L.layerGroup().addTo(map);
    overlayRef.current = L.layerGroup().addTo(map);
    unlinkedLayerRef.current = L.layerGroup();
    if (showUnlinked) unlinkedLayerRef.current.addTo(map);
    primaryLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const ro = new ResizeObserver(() => {
      map.invalidateSize();
      if (
        circleRef.current &&
        focusedAppRef.current === null &&
        focusedMotionRef.current === null
      ) {
        map.fitBounds(circleRef.current.getBounds(), { padding: [32, 32] });
      }
    });
    ro.observe(containerRef.current);

    return () => {
      isTeardownRef.current = true;
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      baseTilesRef.current = null;
      overlayRef.current = null;
      unlinkedLayerRef.current = null;
      primaryLayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Adaptive Esri Light Gray / Dark Gray Canvas basemap with OSM & offline fallbacks
  useEffect(() => {
    const map = mapRef.current;
    const baseGroup = baseTilesRef.current;
    if (!map || !baseGroup) return;

    baseGroup.clearLayers();
    setTileError(false);

    let cancelled = false;

    const attachTiles = (
      url: string,
      options: L.TileLayerOptions,
      onFail: () => void
    ): L.TileLayer => {
      const layer = L.tileLayer(url, { maxZoom: 19, ...options });
      let loaded = false;
      let errors = 0;
      layer.on('tileload', () => {
        if (cancelled) return;
        loaded = true;
        setTileError(false);
      });
      layer.on('tileerror', () => {
        if (cancelled) return;
        errors += 1;
        if (!loaded && errors >= 4) {
          layer.off();
          baseGroup.removeLayer(layer);
          onFail();
        }
      });
      baseGroup.addLayer(layer);
      return layer;
    };

    const baseUrl = theme === 'dark' ? DARK_BASE_URL : LIGHT_BASE_URL;
    const labelsUrl = theme === 'dark' ? DARK_LABELS_URL : LIGHT_LABELS_URL;
    const osmClass = theme === 'dark' ? 'oc-osm-dark' : 'oc-osm-calm';

    let labels: L.TileLayer | null = null;
    attachTiles(baseUrl, { attribution: CANVAS_ATTR, maxNativeZoom: 16 }, () => {
      if (cancelled) return;
      if (labels) baseGroup.removeLayer(labels);
      attachTiles(
        OSM_URL,
        { attribution: OSM_ATTR, subdomains: 'abc', className: osmClass },
        () => {
          if (!cancelled) setTileError(true);
        }
      );
    });
    labels = attachTiles(
      labelsUrl,
      { maxNativeZoom: 16, pane: 'oc-labels', opacity: theme === 'dark' ? 0.9 : 0.85 },
      () => {}
    );

    return () => {
      cancelled = true;
    };
  }, [theme]);

  // Toggle unlinked background filings layer cleanly
  useEffect(() => {
    const map = mapRef.current;
    const unlinkedGroup = unlinkedLayerRef.current;
    if (!map || !unlinkedGroup) return;

    if (showUnlinked) {
      if (!map.hasLayer(unlinkedGroup)) unlinkedGroup.addTo(map);
      // Keep primary accountability pins above unlinked pins
      primaryLayerRef.current?.eachLayer((l) => {
        if (l instanceof L.CircleMarker) l.bringToFront();
      });
    } else {
      if (focusedAppRef.current !== null) {
        const entry = appMarkersRef.current.get(focusedAppRef.current);
        if (entry && !entry.linked) {
          map.closePopup();
          onFocusAppRef.current(null);
        }
      }
      if (map.hasLayer(unlinkedGroup)) map.removeLayer(unlinkedGroup);
    }
  }, [showUnlinked]);

  // Plot ward boundary, radius circle, centre pin, geolocated votes, linked proposals, and unlinked filings
  useEffect(() => {
    const map = mapRef.current;
    const overlay = overlayRef.current;
    const unlinkedGroup = unlinkedLayerRef.current;
    const primaryGroup = primaryLayerRef.current;
    if (!map || !overlay || !unlinkedGroup || !primaryGroup) return;

    isTeardownRef.current = true;
    overlay.clearLayers();
    unlinkedGroup.clearLayers();
    primaryGroup.clearLayers();
    isTeardownRef.current = false;
    appMarkersRef.current.clear();
    motionMarkersRef.current.clear();

    if (wardGeojson) {
      try {
        L.geoJSON(wardGeojson, {
          interactive: false,
          style: {
            color: theme === 'dark' ? '#71717A' : '#52525B',
            weight: 1.15,
            opacity: theme === 'dark' ? 0.55 : 0.5,
            dashArray: '3 4',
            fillColor: '#71717A',
            fillOpacity: theme === 'dark' ? 0.03 : 0.025,
          },
        }).addTo(overlay);
      } catch {
        // ignore malformed geometry
      }
    }

    const ringColor = theme === 'dark' ? '#3B82F6' : '#1D4ED8';
    const circle = L.circle([center.lat, center.lng], {
      radius: radiusKm * 1000,
      color: ringColor,
      weight: 1.5,
      dashArray: '5 5',
      fillColor: ringColor,
      fillOpacity: theme === 'dark' ? 0.07 : 0.038,
      interactive: false,
    }).addTo(overlay);
    circleRef.current = circle;

    const centerIcon = L.divIcon({
      className: 'oc-center-pin',
      html: '<span class="oc-center-pin__halo"></span><span class="oc-center-pin__dot"></span>',
      iconSize: [20, 20],
      iconAnchor: [10, 10],
    });
    L.marker([center.lat, center.lng], {
      icon: centerIcon,
      zIndexOffset: 1000,
      keyboard: false,
    })
      .bindTooltip(
        `<div class="oc-tooltip__meta">${escapeHtml(fsa)}</div><div class="oc-tooltip__addr">${escapeHtml(neighborhood)}</div>`,
        { direction: 'top', offset: [0, -10], className: 'oc-tooltip' }
      )
      .addTo(overlay);

    // 1. Secondary unlinked planning filings
    unlinkedApps.forEach((app) => {
      const isFocused = app.id === focusedAppRef.current;
      const marker = L.circleMarker([app.lat, app.lng], unlinkedAppStyle(theme, isFocused));
      const safeUrl = safeHttpUrl(app.url);
      const type = escapeHtml(appTypeLabel(app.application_type));
      const address = escapeHtml(humanizeAddress(app.address));
      const dist = escapeHtml(formatDistance(app.distance_km));
      const cleanDesc = escapeHtml(cleanText(app.description));

      marker.bindTooltip(
        `<div class="oc-tooltip__meta">${type} · ${dist}</div><div class="oc-tooltip__addr">${address}</div>`,
        { direction: 'top', offset: [0, -7], className: 'oc-tooltip' }
      );
      marker.bindPopup(
        `<div class="oc-popup">
          <div class="oc-popup__meta">
            <span>${type}</span>
            <span>·</span>
            <span class="oc-popup__dist">${dist}</span>
          </div>
          <div class="oc-popup__addr">${address}</div>
          <div class="oc-popup__status">${escapeHtml(app.status || 'Active')} · Unlinked nearby filing</div>
          ${cleanDesc ? `<p class="oc-popup__desc">${cleanDesc}</p>` : ''}
          ${safeUrl ? `<a class="oc-popup__link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">Official filing ↗</a>` : ''}
        </div>`,
        { maxWidth: 276, autoPanPadding: [36, 36] }
      );
      marker.on('click', () => {
        onFocusMotionRef.current(null);
        onFocusAppRef.current(app.id);
      });
      marker.on('popupclose', () => {
        if (isTeardownRef.current) return;
        if (focusedAppRef.current === app.id) onFocusAppRef.current(null);
      });
      marker.addTo(unlinkedGroup);
      appMarkersRef.current.set(app.id, { marker, linked: false });
    });

    // 2. Primary vote/lobbyist-linked proposals
    linkedApps.forEach((app) => {
      const isFocused = app.id === focusedAppRef.current;
      const marker = L.circleMarker([app.lat, app.lng], linkedAppStyle(theme, isFocused));
      const safeUrl = safeHttpUrl(app.url);
      const type = escapeHtml(appTypeLabel(app.application_type));
      const address = escapeHtml(humanizeAddress(app.address));
      const dist = escapeHtml(formatDistance(app.distance_km));
      const cleanDesc = escapeHtml(cleanText(app.description));
      const mCount = app.linked_motions?.length ?? 0;
      const lCount = app.linked_lobbyists?.length ?? 0;
      const linkSummary = [
        mCount > 0 ? `${mCount} matched ${mCount === 1 ? 'vote' : 'votes'}` : null,
        lCount > 0 ? `${lCount} lobbyist ${lCount === 1 ? 'filing' : 'filings'}` : null,
      ]
        .filter(Boolean)
        .join(' · ');

      marker.bindTooltip(
        `<div class="oc-tooltip__meta">Referenced Proposal · ${dist}</div><div class="oc-tooltip__addr">${address}</div>`,
        { direction: 'top', offset: [0, -8], className: 'oc-tooltip' }
      );
      marker.bindPopup(
        `<div class="oc-popup">
          <div class="oc-popup__meta">
            <span>Referenced Proposal</span>
            <span>·</span>
            <span class="oc-popup__dist">${dist}</span>
          </div>
          <div class="oc-popup__addr">${address}</div>
          <div class="oc-popup__status">${type} · ${escapeHtml(app.status || 'Active')}${linkSummary ? ` · ${escapeHtml(linkSummary)}` : ''}</div>
          ${cleanDesc ? `<p class="oc-popup__desc">${cleanDesc}</p>` : ''}
          ${safeUrl ? `<a class="oc-popup__link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">Official filing ↗</a>` : ''}
        </div>`,
        { maxWidth: 280, autoPanPadding: [36, 36] }
      );
      marker.on('click', () => {
        onFocusMotionRef.current(null);
        onFocusAppRef.current(app.id);
      });
      marker.on('popupclose', () => {
        if (isTeardownRef.current) return;
        if (focusedAppRef.current === app.id) onFocusAppRef.current(null);
      });
      marker.addTo(primaryGroup);
      appMarkersRef.current.set(app.id, { marker, linked: true });
    });

    // 3. Primary geolocated matched Council votes (with gentle micro-offset if co-located)
    const coordCounts = new Map<string, number>();
    geolocatedMotions.forEach((m) => {
      const coordKey = `${m.lat.toFixed(4)},${m.lng.toFixed(4)}`;
      const seen = coordCounts.get(coordKey) ?? 0;
      coordCounts.set(coordKey, seen + 1);
      const angle = seen * 2.39996; // golden angle in radians
      const offsetRadius = seen === 0 ? 0 : 0.00014 * Math.sqrt(seen);
      const plotLat = m.lat + offsetRadius * Math.cos(angle);
      const plotLng = m.lng + offsetRadius * Math.sin(angle);

      const isFocused = m.id === focusedMotionRef.current;
      const marker = L.circleMarker(
        [plotLat, plotLng],
        voteMarkerStyle(m.councillor_vote, theme, isFocused)
      );
      const safeUrl = safeHttpUrl(m.url);
      const headline = escapeHtml(splitMotionTitle(m.title).headline);
      const outcome = escapeHtml(voteLabel(m.councillor_vote));
      const tally = m.tally ? ` (${escapeHtml(formatTally(m.tally) || m.tally)})` : '';
      const nearAddr = m.matched_address
        ? escapeHtml(humanizeAddress(m.matched_address))
        : null;

      marker.bindTooltip(
        `<div class="oc-tooltip__meta">${escapeHtml(m.agenda_item)} · Voted ${outcome}</div><div class="oc-tooltip__addr">${headline}</div>`,
        { direction: 'top', offset: [0, -8], className: 'oc-tooltip' }
      );
      marker.bindPopup(
        `<div class="oc-popup">
          <div class="oc-popup__meta">
            <span>Council Vote</span>
            <span>·</span>
            <span class="oc-popup__dist">${escapeHtml(m.agenda_item)}</span>
          </div>
          <div class="oc-popup__addr">${headline}</div>
          <div class="oc-popup__status">Voted ${outcome}${tally}${nearAddr ? ` · Near ${nearAddr}` : ''}</div>
          ${safeUrl ? `<a class="oc-popup__link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">Official TMMIS record ↗</a>` : ''}
        </div>`,
        { maxWidth: 284, autoPanPadding: [36, 36] }
      );
      marker.on('click', () => {
        onFocusAppRef.current(null);
        onFocusMotionRef.current(m.id);
      });
      marker.on('popupclose', () => {
        if (isTeardownRef.current) return;
        if (focusedMotionRef.current === m.id) onFocusMotionRef.current(null);
      });
      marker.addTo(primaryGroup);
      motionMarkersRef.current.set(m.id, { marker, vote: m.councillor_vote });
    });

    map.invalidateSize();
    map.fitBounds(circle.getBounds(), { padding: [32, 32], animate: false });
  }, [
    center.lat,
    center.lng,
    radiusKm,
    fsa,
    neighborhood,
    wardGeojson,
    linkedApps,
    unlinkedApps,
    geolocatedMotions,
    theme,
  ]);

  // Focus & open popup on selected proposal or geolocated motion
  useEffect(() => {
    focusedAppRef.current = focusedAppId;
    focusedMotionRef.current = focusedMotionId;

    appMarkersRef.current.forEach(({ marker, linked }, id) => {
      const isFocused = id === focusedAppId;
      marker.setStyle(
        linked ? linkedAppStyle(theme, isFocused) : unlinkedAppStyle(theme, isFocused)
      );
      if (isFocused) {
        marker.bringToFront();
        if (linked || showUnlinked) {
          mapRef.current?.panTo(marker.getLatLng(), { animate: true });
          if (!marker.isPopupOpen()) marker.openPopup();
        }
      }
    });

    motionMarkersRef.current.forEach(({ marker, vote }, id) => {
      const isFocused = id === focusedMotionId;
      marker.setStyle(voteMarkerStyle(vote, theme, isFocused));
      if (isFocused) {
        marker.bringToFront();
        mapRef.current?.panTo(marker.getLatLng(), { animate: true });
        if (!marker.isPopupOpen()) marker.openPopup();
      }
    });

    if (focusedAppId === null && focusedMotionId === null) {
      mapRef.current?.closePopup();
    }
  }, [focusedAppId, focusedMotionId, theme, showUnlinked, linkedApps, unlinkedApps, geolocatedMotions]);

  const handleRecenter = () => {
    onFocusApp(null);
    onFocusMotion(null);
    if (mapRef.current && circleRef.current) {
      mapRef.current.closePopup();
      mapRef.current.fitBounds(circleRef.current.getBounds(), { padding: [32, 32] });
    }
  };

  return (
    <div
      aria-label={`${radiusKm} km spatial accountability map around ${fsa}`}
      className="relative h-[420px] w-full overflow-hidden rounded-md border border-[var(--oc-border)] bg-[var(--oc-map-bg)] sm:h-[470px]"
    >
      <div ref={containerRef} className="h-full w-full" />

      {/* Top-Left Translucent HUD Bar (strict single row on mobile & desktop) */}
      <div className="pointer-events-auto absolute left-3 top-3 z-[400] max-w-[calc(100%-56px)]">
        <div className="inline-flex flex-nowrap items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--oc-border)] bg-white/88 px-2 py-1.5 text-[11.5px] shadow-2xs backdrop-blur-md sm:gap-2 sm:px-2.5 sm:text-[12px] dark:bg-zinc-900/88">
          <span className="tabular-nums">
            <span className="font-mono font-semibold text-[var(--oc-ink)]">{fsa}</span>
            <span className="text-[var(--oc-ink-tertiary)]"> · </span>
            <span className="text-[var(--oc-ink-secondary)]">
              {radiusKm} km<span className="hidden sm:inline"> radius</span>
            </span>
          </span>

          <span className="h-3.5 w-px shrink-0 bg-[var(--oc-border)]" aria-hidden="true" />

          <button
            type="button"
            role="switch"
            aria-checked={showUnlinked}
            onClick={() => setShowUnlinked((v) => !v)}
            className="focus-ring inline-flex items-center gap-1.5 rounded px-1 py-0.5 text-[var(--oc-ink-secondary)] tabular-nums transition-colors hover:text-[var(--oc-ink)]"
            title="Toggle unlinked nearby planning filings"
          >
            <span
              aria-hidden="true"
              className={`size-1.5 shrink-0 rounded-full transition-colors ${
                showUnlinked
                  ? 'bg-[var(--oc-ink-secondary)]'
                  : 'border border-[var(--oc-ink-tertiary)] bg-transparent'
              }`}
            />
            <span>
              <span className="hidden sm:inline">Unlinked planning filings</span>
              <span className="sm:hidden">Unlinked</span> ({formatNumber(unlinkedApps.length)})
            </span>
          </button>

          <span className="h-3.5 w-px shrink-0 bg-[var(--oc-border)]" aria-hidden="true" />

          <button
            type="button"
            onClick={handleRecenter}
            className="focus-ring rounded px-1 py-0.5 font-medium text-[var(--oc-ink-secondary)] transition-colors hover:text-[var(--oc-ink)]"
          >
            Re-center
          </button>
        </div>

        {geolocatedMotions.length === 0 &&
          linkedApps.length === 0 &&
          !showUnlinked &&
          unlinkedApps.length > 0 && (
            <div className="mt-1.5 inline-flex items-center gap-1.5 rounded-md border border-[var(--oc-border)] bg-white/88 px-2.5 py-1 text-[11.5px] text-[var(--oc-ink-secondary)] shadow-2xs backdrop-blur-md tabular-nums dark:bg-zinc-900/88">
              <span>0 vote-linked sites in {radiusKm} km</span>
              <span className="text-[var(--oc-border-strong)]" aria-hidden="true">
                ·
              </span>
              <button
                type="button"
                onClick={() => setShowUnlinked(true)}
                className="focus-ring rounded font-medium text-[var(--oc-accent)] hover:underline"
              >
                Show {formatNumber(unlinkedApps.length)} unlinked filings
              </button>
            </div>
          )}
      </div>

      {tileError && (
        <div className="pointer-events-none absolute left-3 top-14 z-[400] max-w-xs rounded-md border border-[var(--oc-border)] bg-white/90 px-2.5 py-1.5 text-[11.5px] text-[var(--oc-ink-secondary)] backdrop-blur-md dark:bg-zinc-900/90">
          Basemap tiles offline — radius, ward boundary, and coordinates remain plotted to scale.
        </div>
      )}

      {/* Bottom-Left Translucent Legend (lifted clear of attribution on mobile) */}
      <div className="pointer-events-none absolute bottom-7 left-3 z-[400] max-w-[calc(100%-24px)] sm:bottom-3">
        <div className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-[var(--oc-border)] bg-white/88 px-2.5 py-1 text-[11px] text-[var(--oc-ink-secondary)] shadow-2xs backdrop-blur-md tabular-nums dark:bg-zinc-900/88">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full border border-white bg-[#09090B] dark:border-[#0A0A0C] dark:bg-[#FAFAFA]" />
            <span>Centre</span>
          </span>
          {geolocatedMotions.length > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-[#10B981]" />
              <span>
                {formatNumber(geolocatedMotions.length)} geolocated{' '}
                {geolocatedMotions.length === 1 ? 'vote' : 'votes'}
              </span>
            </span>
          )}
          {linkedApps.length > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-[#1D4ED8] dark:bg-[#3B82F6]" />
              <span>
                {formatNumber(linkedApps.length)} linked{' '}
                {linkedApps.length === 1 ? 'proposal' : 'proposals'}
              </span>
            </span>
          )}
          {showUnlinked && unlinkedApps.length > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-zinc-500 dark:bg-zinc-400" />
              <span>Unlinked filing</span>
            </span>
          )}
          {wardGeojson && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 border-t border-dashed border-zinc-500 dark:border-zinc-400" />
              <span>{wardLabel}</span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
