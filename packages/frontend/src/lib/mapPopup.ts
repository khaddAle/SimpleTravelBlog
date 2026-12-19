import type { MapPoint } from './api.js';
import { countryName } from './countries.js';

/**
 * Content of a pin's popup. Built from DOM nodes because Leaflet renders a
 * string as HTML, and title and place name are free text.
 */
export function mapPopup(
  point: Pick<MapPoint, 'id' | 'title' | 'placeName' | 'country'>,
): HTMLElement {
  const link = document.createElement('a');
  link.className = 'map-pop';
  link.href = `#/beitrag/${point.id}`;
  link.textContent = point.title;

  const where = document.createElement('span');
  where.className = 'map-pop-where';
  where.textContent = `${point.placeName}, ${countryName(point.country)}`;

  const popup = document.createElement('div');
  popup.append(link, where);
  return popup;
}
