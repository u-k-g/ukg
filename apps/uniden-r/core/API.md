# uniden.core public API

All items live in namespace `uniden`. Signatures below are exact Blood 0.0.30
types. Returned lists are owned `Vec`s unless marked as views; input lists are
read slices (`[T]`).

Schema, model, preset, tab, and slug data are generated into `core/data_*.blood`
by `apps/uniden-r/scripts/gen-schemas.ts` from the TypeScript sources. The
generated files are committed and deterministic. The only generated schema
data not spelled out literally is the `from..to` pair of each frequency
setting: `Setting.frequency` expands it to the same sequential integer values
and decimal labels as the TypeScript `range` helper.

## Catalog and lookup

```blood
pub struct TabInfo { pub id: str, pub label: str }
pub fn tabs() -> Vec<TabInfo>
```

The five TABS rows in original order: `user/User Preference`,
`band/Band Setting`, `gps/GPS`, `sound/Sound`, `display/Display`.

```blood
pub fn download_slugs() -> Vec<str>
```

Returns `["R1", "R3", "R4", "R4W", "R7", "R8", "R8W"]`. This is the required
core API order (ascending). App.tsx's `DOWNLOAD_SLUGS` constant contains the
same seven slugs in reverse dropdown order.

```blood
pub fn latest_schema_name_for_slug(slug: str) -> Option<str>
```

Case-sensitive lookup matching `LATEST_SCHEMA_BY_SLUG` in App.tsx:
`R1 -> R1_v160`, `R3 -> R3_v161`, `R4 -> R4_v142`, `R4W -> R4W_v127`,
`R7 -> R7_v151`, `R8 -> R8_v144`, `R8W -> R8W_v142`; any other slug gives
`.None`.

```blood
pub fn schema_names() -> Vec<str>
pub fn schemas() -> Vec<Schema>
pub fn get_schema_by_name(name: str) -> Option<Schema>
```

`schema_names()` and `schemas()` are in SCHEMAS order:
`R1_v160`, `R3_v161`, `R4_v142`, `R4NZ_v128`, `R4W_v127`, `R7_v151`,
`R8_v144`, `R8NZ_v126`, `R8W_v142`, `Unknown3_v100`.
`get_schema_by_name` matches the exact name and builds only that schema.

## Models and device matching

```blood
pub struct ModelMeta {
    pub id: u32
    pub name: str
    pub fw_slug: str
    pub bt: bool
    pub wifi: bool
    pub old_gps_db_key: u32
    pub schema_name: Option<str>
}

pub enum SchemaMatch {
    Ok(Schema)
    OldFirmware(Schema)
    UnknownModel
}

pub fn model_metas() -> Vec<ModelMeta>
pub fn get_model_meta(model_id: u32) -> Option<ModelMeta>
pub fn model_meta(model_id: u32) -> Option<ModelMeta>
pub fn schema_for_meta(meta: ModelMeta) -> Option<Schema>
pub fn schema_model_meta(model_id: u32) -> Option<Schema>
pub fn schema_for_device(model_id: u32, version_ui: i32) -> SchemaMatch
```

`model_metas()` returns all 26 rows of MODELS in original order.
`get_model_meta` and its alias `model_meta` find a row by numeric model ID.
Each row matches the TypeScript table except that the schema is referenced by
`schema_name` (the latest firmware layout name) instead of embedding an owned
Schema; `schema_for_meta` and `schema_model_meta` resolve that name to a
fresh Schema. `old_gps_db_key` is 0 for every row, as in the TypeScript
`model()` helper.

`schema_for_device(model_id, version_ui)`:

- `.UnknownModel` when the model ID is absent or its row has no schema
  (Unknown1, Unknown2, DB EU/IL/US/NZ).
- `.OldFirmware(schema)` when the row has a schema and
  `version_ui < schema.version`.
- `.Ok(schema)` otherwise.

## Schema data types

```blood
@derive(Copy, Eq, Show)
pub enum Unit { Speed, Distance }

pub struct Options {
    pub values: Vec<i32>
    pub labels: Vec<str>
}

pub struct FieldMap {
    pub from: i32
    pub to: i32
}

pub struct Field {
    pub byte: u32
    pub shift: u32
    pub width: u32
    pub map: Vec<FieldMap>
}

pub struct Setting {
    pub name: str
    pub tab: str
    pub description: str
    pub options: Options
    pub unit: Option<Unit>
    pub metric_options: Option<Options>
    pub fields: Vec<Field>
    pub offset: Option<i32>
    pub k_level: bool
}

pub struct KLevelRaw {
    pub city: Vec<i32>
    pub other: Vec<i32>
}

pub struct Schema {
    pub name: str
    pub version: i32
    pub nv_len: u64
    pub k_level_raw: Option<KLevelRaw>
    pub settings: Vec<Setting>
}

pub const K_LEVEL_MIN: i32 = 8

pub fn Options.range(from: i32, to: i32) -> Options
pub fn Setting.frequency(
    name: str, tab: str, from: i32, to: i32, fields: [Field], description: str,
) -> Setting
```

`Options` is parallel values/labels in display order. `Field.map` is an
empty Vec when the field stores the value itself; otherwise `from` is the
option value and `to` is the stored bits. A `Setting` with `offset = .Some(from)`
concatenates its field bits (first field lowest) and adds `from`; frequency
settings carry `options = Options.range(from, to)`, `offset = .Some(from)`,
and decimal string labels for every whole MHz value. `k_level = true` marks a
K block filter mode; `Schema.k_level_raw` maps levels 8..23 to raw strengths
for City (field 0) and every other Detection Mode (field 1). All strings,
including Unicode en dash (`–`) in setting names and `±` in descriptions, are
preserved byte-for-byte.

`Setting.frequency` and `Options.range` are the same constructors used by the
generated schema data; they are public for building synthetic schemas in tests.

## Defaults, active options, and NV codec

```blood
pub fn create_default_values(schema: Schema) -> Vec<i32>
pub fn get_active_options(schema: Schema, setting: Setting, values: [i32]) -> view Options from { setting }
pub fn decode_nv_to_settings(schema: Schema, nv: [u8]) -> Vec<i32>
pub fn encode_settings_to_nv(schema: Schema, values: [i32], orig_nv: Option<[u8]>) -> Vec<u8>
```

`create_default_values` takes the first `options.values` entry of each
setting, or 0 if a setting has no options.

`get_active_options` returns a view tied to `setting`. It returns
`setting.metric_options` when present and the schema's first setting named
exactly `"Speed Unit"` or `"Unit"` currently has an option value whose label
contains `"km"` (case-insensitive). Otherwise it returns `setting.options`.
A missing unit setting, a current value not in that unit setting's options, or
a label without `"km"` selects the normal options.

`decode_nv_to_settings` returns one `i32` per schema setting:

- Offset settings decode fields first-lowest and add `offset`.
- A single unmapped field reads its bits directly.
- Other settings search option values (normal options first, then metric
  options, deduplicated in order): mapped fields must match as flags; unmapped
  fields may hold a stale firmware value and only break ties. The first option
  matching all fields wins; otherwise the first option whose mapped fields
  match; otherwise the default value `fallback`.
- For each K block setting with level mode bits 0 and `k_level_raw` present,
  the raw strength is the 8-bit value split across `byte - 1` bits 2..7 and
  `byte` bits 0..1. The level is the first `8 + index` whose table entry is at
  least the raw strength (or the last level when none is), using the City
  table when the Detection Mode value is 0 and the other table otherwise.

`encode_settings_to_nv` creates a zeroed `schema.nv_len` block, copies the
first `min(orig_nv.len(), out.len())` bytes from `orig_nv` when present, then
for each setting writes its fields in place (masking and preserving unrelated
bits). Offset fields encode `(value - offset) >> at` into each field width;
mapped fields write the mapped bits; values beyond `values.len()` are 0.
For K block levels `>= 8`, the raw strength from the selected table is written
back to the split bits. Masking and shifts use 32-bit unsigned arithmetic with
shift counts clamped to 5 bits as JavaScript does; widths up to 32 bits are
handled without overflowing the shift.

## Presets

```blood
pub struct PresetValue {
    pub name: str
    pub value: i32
}

pub struct SettingsPreset {
    pub id: str
    pub label: str
    pub description: str
    pub schema_prefix: str
    pub values: Vec<PresetValue>
}

pub fn presets() -> Vec<SettingsPreset>
pub fn presets_for_schema(schema_name: str) -> Vec<SettingsPreset>
pub fn get_preset_by_id(id: str) -> Option<SettingsPreset>
pub fn preset_value(preset: SettingsPreset, setting_name: str) -> Option<i32>
pub fn apply_preset(
    schema: Schema, current_values: [i32], preset: SettingsPreset,
) -> (Vec<i32>, u64)
```

`presets()` returns the three PRESETS rows in original order:
`r7-ukg` (`ukg.`), `r7-vortex-recommended` (`Vortex Recommended`), and
`r7-vortex-personal` (`Vortex Personal`), all with prefix `R7_`.
`presets_for_schema` filters by `schema_name.starts_with(preset.schema_prefix)`,
so only `R7_v151` matches today and order is preserved. The generated
`values` lists are the flattened effective maps from the TypeScript presets
(the recommended map used as the shared base plus each variant's overrides),
including exact Unicode en dash setting names such as
`Ka Seg7 35.163Ghz – 35.379Ghz`.

`get_preset_by_id` looks up by exact id. `preset_value` looks up one
setting name in a preset. `apply_preset` copies `current_values`, then for
each schema setting in order replaces the value at that index when the preset
contains its exact name and increments `applied_count`; settings absent from
the preset and the original input slice are left unchanged. If a preset
matches an index past the end of a short input, the gap is zero-filled.

## App offline composition note

The browser timezone step of App.tsx's offline initialization is UI/browser
logic and is intentionally not in core. The rest composes from this API:
`latest_schema_name_for_slug`, `get_schema_by_name`,
`presets_for_schema`, `create_default_values`, and `apply_preset` with the
first returned preset.
