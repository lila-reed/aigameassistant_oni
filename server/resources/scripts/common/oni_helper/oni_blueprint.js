/** Shared, side-effect-free validation and projection helpers for Oni blueprints. */
/** The serialized blueprint format identifier. */
export const ONI_BLUEPRINT_FORMAT = 'oni.blueprint.v1';
/** Maximum permitted UTF-16 code units in a serialized blueprint. */
export const ONI_BLUEPRINT_MAX_JSON_LENGTH = 1_048_576;
/** Maximum number of item records in a blueprint. */
export const ONI_BLUEPRINT_MAX_ITEMS = 4096;
/** Maximum number of numbered markers in a blueprint. */
export const ONI_BLUEPRINT_MAX_MARKERS = 99;
/** Throw a consistent validation error for malformed blueprint input. */
export function fail(path, message) {
    throw new TypeError(`Invalid blueprint at ${path}: ${message}`);
}
/** Check that a value is a plain JSON-style record. */
function record(value, path) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        fail(path, 'expected an object');
    return value;
}
/** Reject unrecognized fields instead of silently dropping them on import. */
function only(value, path, names) {
    const allowed = names.split(' ');
    for (const key of Object.keys(value))
        if (!allowed.includes(key))
            fail(path, 'unknown field ' + key);
}
/** Check a string and its UTF-16 length limit. */
function stringValue(value, path, maxLength, nonempty = false) {
    if (typeof value !== 'string')
        fail(path, 'expected a string');
    if (value.length > maxLength)
        fail(path, `must be at most ${maxLength} UTF-16 code units`);
    if (nonempty && !value.trim())
        fail(path, 'must not be empty');
    return value;
}
/** Check an integer coordinate or count. */
export function integer(value, path, min, max) {
    if (!Number.isInteger(value) || value < min || value > max) {
        fail(path, `expected an integer from ${min} through ${max}`);
    }
    return value;
}
/** Check a finite numeric physical property. */
function finiteNumber(value, path, min) {
    if (typeof value !== 'number' || !Number.isFinite(value) || (min !== undefined && value < min)) {
        fail(path, min === undefined ? 'expected a finite number' : `expected a finite number at least ${min}`);
    }
    return value;
}
/** Validate a blueprint and return a fresh normalized object. */
export function parseBlueprint(value) {
    let source = value;
    if (typeof source === 'string') {
        if (source.length > ONI_BLUEPRINT_MAX_JSON_LENGTH)
            fail('$', `JSON exceeds ${ONI_BLUEPRINT_MAX_JSON_LENGTH} UTF-16 code units`);
        try {
            source = JSON.parse(source);
        }
        catch (error) {
            fail('$', `invalid JSON (${String(error)})`);
        }
    }
    let serialized;
    try {
        serialized = JSON.stringify(source);
    }
    catch {
        fail('$', 'value is not JSON serializable');
    }
    if (typeof serialized !== 'string')
        fail('$', 'value is not JSON serializable');
    if (serialized.length > ONI_BLUEPRINT_MAX_JSON_LENGTH)
        fail('$', `JSON exceeds ${ONI_BLUEPRINT_MAX_JSON_LENGTH} UTF-16 code units`);
    const root = record(source, '$');
    only(root, '$', 'format size notes items markers');
    if (root.format !== ONI_BLUEPRINT_FORMAT)
        fail('format', `expected ${ONI_BLUEPRINT_FORMAT}`);
    if (!Array.isArray(root.size) || root.size.length !== 2)
        fail('size', 'expected [width, height]');
    const width = integer(root.size[0], 'size[0]', 1, 512);
    const height = integer(root.size[1], 'size[1]', 1, 512);
    const notesInput = record(root.notes, 'notes');
    only(notesInput, 'notes', 'title function construction startup remarks');
    const notes = {
        title: stringValue(notesInput.title, 'notes.title', 80),
        function: stringValue(notesInput.function, 'notes.function', 2000),
        construction: stringValue(notesInput.construction, 'notes.construction', 2000),
        startup: stringValue(notesInput.startup, 'notes.startup', 2000),
        remarks: stringValue(notesInput.remarks, 'notes.remarks', 2000),
    };
    if (!Array.isArray(root.items))
        fail('items', 'expected an array');
    if (root.items.length > ONI_BLUEPRINT_MAX_ITEMS)
        fail('items', `maximum is ${ONI_BLUEPRINT_MAX_ITEMS}`);
    const seenAnchors = new Set();
    const items = root.items.map((raw, index) => {
        const path = `items[${index}]`;
        const item = record(raw, path);
        const x = integer(item.x, `${path}.x`, 0, width - 1);
        const y = integer(item.y, `${path}.y`, 0, height - 1);
        if (item.kind === 'matter') {
            only(item, path, 'kind x y element massKg temperatureK disease diseaseCount');
            const key = 'matter:' + x + ',' + y;
            if (seenAnchors.has(key))
                fail(path, 'duplicate matter cell');
            seenAnchors.add(key);
            const matter = {
                kind: 'matter', x, y,
                element: stringValue(item.element, `${path}.element`, 128, true),
                massKg: finiteNumber(item.massKg, `${path}.massKg`, 0),
                temperatureK: finiteNumber(item.temperatureK, `${path}.temperatureK`, 0),
            };
            if (item.disease !== undefined)
                matter.disease = stringValue(item.disease, `${path}.disease`, 128);
            if (item.diseaseCount !== undefined)
                matter.diseaseCount = integer(item.diseaseCount, `${path}.diseaseCount`, 0, 2147483647);
            return matter;
        }
        only(item, path, 'kind x y prefab layer orientation materials footprint ports settings state contents connections');
        if (typeof item.kind !== 'string' || !['building', 'wall', 'pipe', 'wire'].includes(item.kind))
            fail(`${path}.kind`, 'unsupported item kind');
        const kind = item.kind;
        const layer = stringValue(item.layer, `${path}.layer`, 128, true);
        const anchor = `${layer}\u0000${x},${y}`;
        if (seenAnchors.has(anchor))
            fail(path, `duplicate structure layer and anchor (${layer}, ${x}, ${y})`);
        seenAnchors.add(anchor);
        if (!Array.isArray(item.materials) || item.materials.some((v) => typeof v !== 'string'))
            fail(`${path}.materials`, 'expected an array of strings');
        if (!Array.isArray(item.footprint) || item.footprint.length === 0 || item.footprint.length > 256)
            fail(`${path}.footprint`, 'expected a non-empty array of [dx, dy] cells');
        const footprint = item.footprint.map((cell, cellIndex) => {
            if (!Array.isArray(cell) || cell.length !== 2)
                fail(`${path}.footprint[${cellIndex}]`, 'expected [dx, dy]');
            const dx = integer(cell[0], `${path}.footprint[${cellIndex}][0]`, -511, 511);
            const dy = integer(cell[1], `${path}.footprint[${cellIndex}][1]`, -511, 511);
            if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height)
                fail(`${path}.footprint[${cellIndex}]`, 'occupied cell is outside blueprint bounds');
            return [dx, dy];
        });
        const structure = {
            kind, x, y,
            prefab: stringValue(item.prefab, `${path}.prefab`, 128, true),
            orientation: stringValue(item.orientation, `${path}.orientation`, 128, true),
            layer,
            materials: [...item.materials],
            footprint,
        };
        if (item.connections !== undefined)
            structure.connections = integer(item.connections, `${path}.connections`, 0, 2147483647);
        if (item.ports !== undefined) {
            if (!Array.isArray(item.ports))
                fail(`${path}.ports`, 'expected an array');
            structure.ports = item.ports.map((port, i) => {
                const at = path + '.ports[' + i + ']';
                const p = record(port, at);
                only(p, at, 'x y medium direction');
                return { x: integer(p.x, at + '.x', -512, 512), y: integer(p.y, at + '.y', -512, 512),
                    medium: stringValue(p.medium, at + '.medium', 128, true), direction: stringValue(p.direction, at + '.direction', 128, true) };
            });
        }
        if (item.settings !== undefined) {
            structure.settings = { ...record(item.settings, path + '.settings') };
            for (const [key, v] of Object.entries(structure.settings)) {
                if (key.length > 128 || !(v === null || typeof v === 'string' && v.length <= 256 || typeof v === 'boolean' || Number.isFinite(v)))
                    fail(path + '.settings', 'invalid setting');
            }
        }
        if (item.state !== undefined)
            structure.state = stringValue(item.state, `${path}.state`, 128);
        if (item.contents !== undefined) {
            if (!Array.isArray(item.contents))
                fail(`${path}.contents`, 'expected an array');
            structure.contents = item.contents.map((rawContent, i) => {
                const content = record(rawContent, `${path}.contents[${i}]`);
                only(content, path + '.contents', 'element massKg temperatureK');
                return {
                    element: stringValue(content.element, `${path}.contents[${i}].element`, 128, true),
                    massKg: finiteNumber(content.massKg, `${path}.contents[${i}].massKg`, 0),
                    temperatureK: finiteNumber(content.temperatureK, `${path}.contents[${i}].temperatureK`, 0),
                };
            });
        }
        return structure;
    });
    if (!Array.isArray(root.markers))
        fail('markers', 'expected an array');
    if (root.markers.length > ONI_BLUEPRINT_MAX_MARKERS)
        fail('markers', `maximum is ${ONI_BLUEPRINT_MAX_MARKERS}`);
    if (!items.length && !root.markers.length)
        fail('$', 'empty blueprint');
    const locations = new Set();
    const markerNumbers = new Set();
    const markers = root.markers.map((raw, index) => {
        const path = `markers[${index}]`;
        const marker = record(raw, path);
        const number = integer(marker.number, `${path}.number`, 1, 999);
        if (markerNumbers.has(number))
            fail(`${path}.number`, `duplicate marker number ${number}`);
        markerNumbers.add(number);
        only(marker, path, 'number x y note');
        const x = integer(marker.x, path + '.x', 0, width - 1);
        const y = integer(marker.y, path + '.y', 0, height - 1);
        const cell = y * width + x;
        if (locations.has(cell))
            fail(path, 'overlapping markers');
        locations.add(cell);
        return {
            number, x, y,
            note: stringValue(marker.note, `${path}.note`, 1000),
        };
    });
    return { format: ONI_BLUEPRINT_FORMAT, size: [width, height], notes, items, markers };
}
