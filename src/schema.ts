/** Generate JSON Schema (Draft 2020-12) for `kiku.contract.json` configuration files. */
export function generateContractJsonSchema(): Record<string, unknown> {
  const colorVal = { oneOf: [{ type: "string", minLength: 1 }, { type: "object", additionalProperties: { type: "string", minLength: 1 } }] };
  const strArr = { type: "array", items: { type: "string" } };
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://kiku.dev/schemas/kiku.contract.schema.json",
    title: "Kiku UI Contract",
    description: "Schema for kiku.contract.json defining tokens, layers, motion, aesthetics, and component roles.",
    type: "object",
    additionalProperties: false,
    properties: {
      $schema: { type: "string" },
      extends: {
        description: "Preset name (minimal | editorial | industrial), relative contract path, or array of base contracts.",
        oneOf: [{ type: "string" }, { type: "object" }, { type: "array", items: { oneOf: [{ type: "string" }, { type: "object" }] } }],
      },
      themeSwitchStrategy: { type: "string", enum: ["media", "class", "data-theme"], default: "class" },
      layers: { type: "array", items: { type: "string", minLength: 1 }, minItems: 1 },
      motion: {
        type: "object",
        additionalProperties: false,
        properties: {
          reducedMotion: { type: "string", enum: ["instant", "opacity-only"] },
          tokens: {
            type: "object",
            additionalProperties: {
              type: "object",
              required: ["durationMs", "easing", "properties"],
              properties: {
                durationMs: { type: "number", minimum: 0 },
                easing: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4 },
                properties: { type: "array", items: { type: "string", enum: ["opacity", "transform", "color", "background-color", "border-color"] } },
              },
            },
          },
        },
      },
      aesthetics: {
        type: "object",
        additionalProperties: false,
        properties: {
          enabled: { type: "boolean" },
          maxSurfaceNestingDepth: { type: "integer", minimum: 1 },
          maxPrimaryCtaPerViewport: { type: "integer", minimum: 1 },
          minHeadingBodyRatio: { type: "number", minimum: 1 },
          maxProseLineWidthCh: { type: "integer", minimum: 20 },
        },
      },
      contrast: {
        type: "object",
        additionalProperties: false,
        properties: {
          normalTextMin: { type: "number", minimum: 1 },
          largeTextMin: { type: "number", minimum: 1 },
          uiComponentMin: { type: "number", minimum: 1 },
        },
      },
      surfaces: { type: "object", additionalProperties: colorVal },
      inks: { type: "object", additionalProperties: colorVal },
      borders: { type: "object", additionalProperties: colorVal },
      interactions: { type: "object", additionalProperties: { type: "object" } },
      roles: {
        type: "object",
        additionalProperties: {
          type: "object",
          required: ["base", "ownedProperties"],
          additionalProperties: false,
          properties: {
            base: strArr,
            variants: { type: "object", additionalProperties: { type: "object", additionalProperties: strArr } },
            defaultVariants: { type: "object", additionalProperties: { type: "string" } },
            compoundVariants: {
              type: "array",
              items: {
                type: "object",
                required: ["when", "classes"],
                additionalProperties: false,
                properties: { when: { type: "object", additionalProperties: { type: "string" } }, classes: strArr },
              },
            },
            ownedProperties: strArr,
          },
        },
      },
    },
  };
}

/** Generate JSON Schema (Draft 2020-12) for W3C Design Tokens (`tokens.json`) with kiku theme mode extensions. */
export function generateDtcgJsonSchema(): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://kiku.dev/schemas/kiku.dtcg.schema.json",
    title: "Kiku W3C DTCG Tokens",
    description: "Schema for W3C Design Tokens Community Group JSON files consumed by kiku.",
    type: "object",
    $defs: {
      tokenNode: {
        type: "object",
        properties: {
          $type: { type: "string", enum: ["color", "dimension", "duration", "fontFamily", "fontWeight", "number", "cubicBezier"] },
          $value: {},
          $description: { type: "string" },
          $extensions: { type: "object", properties: { "com.kiku": { type: "object", properties: { modes: { type: "object", additionalProperties: { type: "string" } } } } } },
        },
        additionalProperties: { $ref: "#/$defs/tokenNode" },
      },
    },
    additionalProperties: { $ref: "#/$defs/tokenNode" },
  };
}
