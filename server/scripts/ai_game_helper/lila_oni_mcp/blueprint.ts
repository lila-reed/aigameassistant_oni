import { ONI_BLUEPRINT_FORMAT, ONI_BLUEPRINT_MAX_ITEMS, ONI_BLUEPRINT_MAX_MARKERS, ONI_BLUEPRINT_MAX_JSON_LENGTH, parseBlueprint as validate, fail, integer } from '../../../resources/scripts/common/oni_helper/oni_blueprint.js';
export { ONI_BLUEPRINT_FORMAT, ONI_BLUEPRINT_MAX_ITEMS, ONI_BLUEPRINT_MAX_MARKERS, ONI_BLUEPRINT_MAX_JSON_LENGTH };

/** Required human-readable blueprint notes. */
export interface OniBlueprintNotes {
  /** Blueprint title, limited to 80 UTF-16 code units. */
  title: string;
  /** Functional description, limited to 2000 UTF-16 code units. */
  function: string;
  /** Construction instructions, limited to 2000 UTF-16 code units. */
  construction: string;
  /** Startup instructions, limited to 2000 UTF-16 code units. */
  startup: string;
  /** Additional remarks, limited to 2000 UTF-16 code units. */
  remarks: string;
}

/** A matter cell containing an element and its physical properties. */
export interface OniBlueprintMatter {
  /** Item discriminator. */
  kind: 'matter';
  /** Blueprint-local horizontal coordinate, with left edge at zero. */
  x: number;
  /** Blueprint-local vertical coordinate, with bottom edge at zero. */
  y: number;
  /** Element identifier. */
  element: string;
  /** Matter mass in kilograms. */
  massKg: number;
  /** Temperature in kelvin. */
  temperatureK: number;
  /** Optional disease identifier. */
  disease?: string;
  /** Optional disease particle count. */
  diseaseCount?: number;
}

/** An item contained in a building or other supported structure. */
export interface OniBlueprintContent {
  /** Element identifier. */
  element: string;
  /** Contained matter mass in kilograms. */
  massKg: number;
  /** Contained matter temperature in kelvin. */
  temperatureK: number;
}

/** Rotated port offset, relative to its structure's anchor. */
export interface OniBlueprintPort {
  /** Horizontal offset. */
  x: number;
  /** Vertical offset. */
  y: number;
  /** Power, logic or conduit medium. */
  medium: string;
  /** Input, output, secondary port or logic control. */
  direction: string;
}

/** A non-matter building, tile, pipe, or wire record. */
export interface OniBlueprintStructure {
  /** Structure discriminator. */
  kind: 'building' | 'wall' | 'pipe' | 'wire';
  /** Blueprint-local horizontal anchor coordinate. */
  x: number;
  /** Blueprint-local vertical anchor coordinate. */
  y: number;
  /** Game prefab identifier. */
  prefab: string;
  /** Game layer identifier used to detect duplicate anchors. */
  layer: string;
  /** Native ONI orientation name. */
  orientation: string;
  /** Material element identifiers. */
  materials: string[];
  /** All occupied cells as offsets from the anchor. */
  footprint: [number, number][];
  /** Optional integer connection metadata. */
  connections?: number;
  /** Optional port descriptors. */
  ports?: OniBlueprintPort[];
  /** Optional structure settings. */
  settings?: Record<string, unknown>;
  /** Optional serialized structure state. */
  state?: string;
  /** Optional contents stored by this structure. */
  contents?: OniBlueprintContent[];
}

/** One item record in a blueprint. */
export type OniBlueprintItem = OniBlueprintMatter | OniBlueprintStructure;

/** A numbered note marker positioned inside the blueprint bounds. */
export interface OniBlueprintMarker {
  /** Marker number in the inclusive range 1 through 999. */
  number: number;
  /** Blueprint-local horizontal coordinate. */
  x: number;
  /** Blueprint-local vertical coordinate. */
  y: number;
  /** Marker note, limited to 1000 UTF-16 code units. */
  note: string;
}

/** Validated, portable blueprint data. */
export interface OniBlueprint {
  /** Serialized blueprint format identifier. */
  format: typeof ONI_BLUEPRINT_FORMAT;
  /** Blueprint width and height, each from 1 through 512. */
  size: [number, number];
  /** Required explanatory notes. */
  notes: OniBlueprintNotes;
  /** Matter and structure records. */
  items: OniBlueprintItem[];
  /** Numbered explanatory markers. */
  markers: OniBlueprintMarker[];
}

/** Projected item with world coordinates replacing local coordinates. */
export type OniProjectedItem = Readonly<OniBlueprintItem>;

/** A read-only candidate for placing a blueprint at a world origin. */
export interface OniBlueprintProjection {
  /** Projection result identifier. */
  readonly format: 'oni.blueprint.projection.v1';
  /** Original blueprint dimensions. */
  readonly size: readonly [number, number];
  /** Requested world coordinate of the blueprint's lower-left corner. */
  readonly origin: readonly [number, number];
  /** Absolute, projected item records. */
  readonly items: readonly OniProjectedItem[];
  /** Absolute, projected marker records. */
  readonly markers: readonly Readonly<OniBlueprintMarker>[];
  /** Constraints needed to reconstruct and review this placement. */
  readonly constraints: {
    /** Inclusive world bounds occupied by the blueprint rectangle. */
    readonly bounds: Readonly<{ minX: number; minY: number; maxX: number; maxY: number }>;
    /** Every projected structure footprint cell, for collision checking. */
    readonly occupiedCells: readonly Readonly<{ x: number; y: number; layer: string; itemIndex: number }>[];
    /** Source blueprint local origin and dimensions. */
    readonly reconstruction: Readonly<{ sourceOrigin: readonly [number, number]; size: readonly [number, number] }>;
  };
}

/** Both browser and host use the same normalized interchange schema. */
export function parseBlueprint(value: unknown): OniBlueprint {
  return validate(value) as OniBlueprint;
}

/** Repeat a blueprint in a regular grid, offsetting marker numbers per copy. */
export function repeatBlueprint(bp: OniBlueprint, columns: number, rows: number, gapX = 0, gapY = 0): OniBlueprint {
  const source = parseBlueprint(bp);
  integer(columns, 'columns', 1, ONI_BLUEPRINT_MAX_ITEMS);
  integer(rows, 'rows', 1, ONI_BLUEPRINT_MAX_ITEMS);
  integer(gapX, 'gapX', 0, 512);
  integer(gapY, 'gapY', 0, 512);
  const width = columns * source.size[0] + (columns - 1) * gapX;
  const height = rows * source.size[1] + (rows - 1) * gapY;
  if (width > 512 || height > 512) fail('repeat.size', 'tiled dimensions exceed 512');
  const itemCount = source.items.length * columns * rows;
  const markerCount = source.markers.length * columns * rows;
  if (itemCount > ONI_BLUEPRINT_MAX_ITEMS) fail('repeat.items', `tiled count exceeds ${ONI_BLUEPRINT_MAX_ITEMS}`);
  if (markerCount > ONI_BLUEPRINT_MAX_MARKERS) fail('repeat.markers', `tiled count exceeds ${ONI_BLUEPRINT_MAX_MARKERS}`);
  const used = new Set(source.markers.map(m=>m.number));
  const items: OniBlueprintItem[] = [];
  const markers: OniBlueprintMarker[] = [];
  let nextMarkerNumber = 1;
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const dx = column * (source.size[0] + gapX);
    const dy = row * (source.size[1] + gapY);
    for (const item of source.items) {
      const copy = structuredClone(item);
      copy.x += dx;
      copy.y += dy;
      items.push(copy);
    }
    for (const marker of source.markers) {
      // Preserve numbers referenced by the source notes and allocate spare numbers for copies.
      while (used.has(nextMarkerNumber)) nextMarkerNumber++;
      const number = row===0 && column===0 ? marker.number : nextMarkerNumber++;
      markers.push({ ...marker, number, x: marker.x + dx, y: marker.y + dy });
    }
  }
  return parseBlueprint({ format: ONI_BLUEPRINT_FORMAT, size: [width, height], notes: source.notes, items, markers });
}

/** Project all local blueprint coordinates to an absolute world origin. */
export function projectBlueprint(bp: OniBlueprint, x: number, y: number): OniBlueprintProjection {
  const source = parseBlueprint(bp);
  integer(x, 'origin.x', -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  integer(y, 'origin.y', -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(x + source.size[0] - 1) || !Number.isSafeInteger(y + source.size[1] - 1)) fail('origin', 'projected bounds exceed safe integer coordinates');
  const items = source.items.map((item) => ({ ...item, x: item.x + x, y: item.y + y })) as OniProjectedItem[];
  const markers = source.markers.map((marker) => ({ ...marker, x: marker.x + x, y: marker.y + y }));
  const occupiedCells: { x: number; y: number; layer: string; itemIndex: number }[] = [];
  source.items.forEach((item, itemIndex) => {
    if (item.kind === 'building' || item.kind === 'wall' || item.kind === 'pipe' || item.kind === 'wire') {
      for (const [dx, dy] of item.footprint) occupiedCells.push({ x: x + item.x + dx, y: y + item.y + dy, layer: item.layer, itemIndex });
    }
  });
  return {
    format: 'oni.blueprint.projection.v1',
    size: [...source.size],
    origin: [x, y],
    items,
    markers,
    constraints: {
      bounds: { minX: x, minY: y, maxX: x + source.size[0] - 1, maxY: y + source.size[1] - 1 },
      occupiedCells,
      reconstruction: { sourceOrigin: [x, y], size: [...source.size] },
    },
  };
}
