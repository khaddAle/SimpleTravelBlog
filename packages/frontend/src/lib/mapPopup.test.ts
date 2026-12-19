import { describe, it, expect } from 'vitest';
import { mapPopup } from './mapPopup.js';

const point = {
  id: 'p1',
  title: 'Berge',
  lat: 47,
  lng: 11,
  country: 'AT',
  placeName: 'Zugspitze',
};

describe('mapPopup', () => {
  it('links the title to the post and names place and country', () => {
    const el = mapPopup(point);
    const link = el.querySelector('a.map-pop');
    expect(link?.getAttribute('href')).toBe('#/beitrag/p1');
    expect(link?.textContent).toBe('Berge');
    expect(el.querySelector('.map-pop-where')?.textContent).toBe('Zugspitze, Österreich');
  });

  it('shows markup in a title or place name as plain text', () => {
    const markup = '<img src=x onerror=alert(1)>';
    const el = mapPopup({ ...point, title: markup, placeName: markup });
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('a.map-pop')?.textContent).toBe(markup);
    expect(el.querySelector('.map-pop-where')?.textContent).toBe(`${markup}, Österreich`);
  });
});
