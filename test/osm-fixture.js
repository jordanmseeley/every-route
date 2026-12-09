// Builds a tiny .osm.pbf from invented nodes and ways, for the street tests.
// (Lives in test/, so `node --test` runs it too; it defines helpers and no tests.)
import Pbf from 'pbf';
import { deflateSync } from 'node:zlib';

const enc = write => { const p = new Pbf(); write(p); return Buffer.from(p.finish()); };

function block(nodes, ways) {
  const strings = ['', 'highway', ...new Set(ways.map(w => w.highway))];
  const group = enc(g => {
    if (nodes.length) {
      g.writeMessage(2, (_, p) => {
        let id = 0, la = 0, lo = 0;
        const ids = [], lats = [], lons = [];
        for (const n of nodes) {
          const rla = Math.round(n.lat * 1e7), rlo = Math.round(n.lng * 1e7);
          ids.push(n.id - id); lats.push(rla - la); lons.push(rlo - lo);
          id = n.id; la = rla; lo = rlo;
        }
        p.writePackedSVarint(1, ids); p.writePackedSVarint(8, lats); p.writePackedSVarint(9, lons);
      });
    }
    for (const w of ways) {
      g.writeMessage(3, (_, p) => {
        p.writeVarintField(1, w.id);
        p.writePackedVarint(2, [1]);
        p.writePackedVarint(3, [strings.indexOf(w.highway)]);
        let prev = 0;
        p.writePackedSVarint(8, w.refs.map(r => { const d = r - prev; prev = r; return d; }));
      });
    }
  });
  return enc(b => {
    b.writeMessage(1, (_, p) => strings.forEach(s => p.writeStringField(1, s)));
    b.writeBytesField(2, group);
  });
}

function fileBlob(type, data, compress) {
  const blob = enc(b => {
    if (compress) { b.writeVarintField(2, data.length); b.writeBytesField(3, deflateSync(data)); } else b.writeBytesField(1, data);
  });
  const header = enc(h => { h.writeStringField(1, type); h.writeVarintField(3, blob.length); });
  const len = Buffer.alloc(4);
  len.writeUInt32BE(header.length);
  return Buffer.concat([len, header, blob]);
}

/**
 * nodes: [{ id, lat, lng }], ways: [{ id, highway, refs: [nodeId, ...] }].
 * Nodes go in one block and ways in the next, as in a Geofabrik file.
 */
export function makePbf(nodes, ways, { compress = true } = {}) {
  return Buffer.concat([
    fileBlob('OSMHeader', enc(h => h.writeStringField(4, 'fixture')), false),
    fileBlob('OSMData', block(nodes, []), compress),
    fileBlob('OSMData', block([], ways), compress),
  ]);
}

/** A straight street of `count` nodes from a to b, numbered from `firstId`. */
export function street(firstId, a, b, count) {
  return Array.from({ length: count }, (_, i) => ({
    id: firstId + i,
    lat: a[0] + (b[0] - a[0]) * i / (count - 1),
    lng: a[1] + (b[1] - a[1]) * i / (count - 1),
  }));
}
