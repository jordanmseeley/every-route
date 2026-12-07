import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeName, loadCities } from '../src/build/names.js';

const city = (name, country, adminCode, population, lat, lng) =>
  ({ name, country, adminCode, population, loc: { coordinates: [lng, lat] } });

test('a big city 15 km away beats a small town 2 km away', () => {
  const cities = [city('Smallville', 'US', 'CO', 2000, 40.02, -105), city('Bigton', 'US', 'CO', 600000, 40.135, -105)];
  assert.equal(placeName([40, -105], cities), 'Bigton, CO');
});

test('US names use the state code, others use the country name', () => {
  assert.equal(placeName([40, -105], [city('Portland', 'US', 'OR', 1e5, 40, -105)]), 'Portland, OR');
  assert.equal(placeName([51.5, -0.12], [city('London', 'GB', 'ENG', 1e6, 51.5, -0.12)]), 'London, United Kingdom');
});

test('falls back to the nearest city when none is within 30 km', () => {
  const cities = [city('Far', 'FR', '11', 5e6, 10, 10), city('Near', 'FR', '11', 1500, 41, -105)];
  assert.equal(placeName([40, -105], cities), 'Near, France');
});

test('real data: well-known city centres', () => {
  const cities = loadCities();
  assert.equal(placeName([51.5074, -0.1278], cities), 'London, United Kingdom');
  assert.equal(placeName([40.7580, -73.9855], cities), 'New York City, NY');
  assert.equal(placeName([48.8566, 2.3522], cities), 'Paris, France');
});
