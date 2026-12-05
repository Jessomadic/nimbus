// MCP servers written in Rust or Go describe numbers with formats such as uint32 or int64.
// The SDK's validator does not know them and logs a warning for every such field on every
// connection. Rewrite them as the equivalent bounds so output is still checked, then validate.
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';

const BOUNDS = {
  uint8: [0, 255], uint16: [0, 65535], uint32: [0, 4294967295], uint64: [0, Number.MAX_SAFE_INTEGER], uint: [0, Number.MAX_SAFE_INTEGER],
  int8: [-128, 127], int16: [-32768, 32767], int32: [-2147483648, 2147483647], int64: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  float: null, double: null
};

export function normalizeNumberFormats(schema, seen = new WeakMap()) {
  if (Array.isArray(schema)) return schema.map(item => normalizeNumberFormats(item, seen));
  if (!schema || typeof schema !== 'object') return schema;
  if (seen.has(schema)) return seen.get(schema);
  const out = {}; seen.set(schema, out);
  for (const [key, value] of Object.entries(schema)) out[key] = key === 'const' || key === 'default' || key === 'enum' || key === 'examples' ? value : normalizeNumberFormats(value, seen);
  if (typeof out.format === 'string' && Object.hasOwn(BOUNDS, out.format)) {
    const bounds = BOUNDS[out.format]; delete out.format;
    if (bounds) {
      if (out.minimum === undefined && out.exclusiveMinimum === undefined) out.minimum = bounds[0];
      if (out.maximum === undefined && out.exclusiveMaximum === undefined) out.maximum = bounds[1];
    }
  }
  return out;
}

export function mcpSchemaValidator(base = new AjvJsonSchemaValidator()) {
  return { getValidator: schema => base.getValidator(normalizeNumberFormats(schema)) };
}
