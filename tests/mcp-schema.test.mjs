import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeNumberFormats, mcpSchemaValidator } from '../runtime/mcp-schema.js';

test('Rust-style number formats become bounds, are still enforced, and log nothing', t => {
  const warnings = [];
  for (const level of ['warn', 'log', 'error']) t.mock.method(console, level, (...args) => warnings.push(args.join(' ')));
  const schema = { type: 'object', properties: { count: { type: 'integer', format: 'uint32' }, offset: { type: 'integer', format: 'int64', minimum: -5 }, ratio: { type: 'number', format: 'double' }, when: { type: 'string', format: 'date-time' }, nested: { anyOf: [{ type: 'object', properties: { n: { type: 'integer', format: 'uint64' } } }] } } };
  const normal = normalizeNumberFormats(schema);
  assert.deepEqual(normal.properties.count, { type: 'integer', minimum: 0, maximum: 4294967295 });
  assert.equal(normal.properties.offset.minimum, -5, 'existing bounds are kept');
  assert.equal(normal.properties.ratio.format, undefined);
  assert.equal(normal.properties.when.format, 'date-time', 'standard formats are untouched');
  assert.equal(normal.properties.nested.anyOf[0].properties.n.minimum, 0);
  assert.equal(schema.properties.count.format, 'uint32', 'the original schema is not changed');
  const validate = mcpSchemaValidator().getValidator(schema);
  assert.equal(validate({ count: 3, ratio: 0.5, when: '2026-12-05T10:00:00Z', nested: { n: 1 } }).valid, true);
  assert.equal(validate({ count: -1 }).valid, false, 'a negative uint32 is still rejected');
  assert.equal(validate({ count: 4294967296 }).valid, false);
  assert.equal(validate({ when: 'not a date' }).valid, false, 'standard formats are still checked');
  assert.deepEqual(warnings.filter(w => /unknown format/.test(w)), []);
});
