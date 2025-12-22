/**
 * Generate LiveModels TypeScript types from model schemas
 */

interface ModelField {
  name: string;
  type:
    | "string"
    | "number"
    | "boolean"
    | "date"
    | "object"
    | "array"
    | "objectId";
  rules: Array<{
    type: string;
    value?: any;
  }>;
  schema?: ModelField[];
  items?: ModelField;
  default?: any;
}

interface ModelSchema {
  modelName: string;
  fields: ModelField[];
  indexes?: Array<{
    fields: string[];
  }>;
  options?: {
    timestamps?: boolean;
  };
}

/**
 * Convert model field type to TypeScript type string
 */
function fieldTypeToTS(field: ModelField, indent: string = ""): string {
  const { type, schema, items } = field;

  switch (type) {
    case "string":
    case "objectId":
      return "string";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "date":
      return "string"; // ISO date string
    case "object":
      if (schema && schema.length > 0) {
        const props = schema
          .map((f) => {
            const tsType = fieldTypeToTS(f, indent + "  ");
            const optional = f.rules.every((r) => r.type !== "required")
              ? "?"
              : "";
            return `${indent}  ${f.name}${optional}: ${tsType};`;
          })
          .join("\n");
        return `{\n${props}\n${indent}}`;
      }
      return "Record<string, any>";
    case "array":
      if (items) {
        const itemType = fieldTypeToTS(items, indent + "  ");
        return `${itemType}[]`;
      }
      return "any[]";
    default:
      return "any";
  }
}

/**
 * Get enum values from field rules
 */
function getEnumValues(field: ModelField): string[] | null {
  const enumRule = field.rules.find((r) => r.type === "enum");
  if (enumRule && Array.isArray(enumRule.value)) {
    return enumRule.value;
  }
  return null;
}

/**
 * Generate filters type from model schema
 */
function generateFilters(schema: ModelSchema): string {
  const filterFields: string[] = [];

  // Always include id filter
  filterFields.push("id?: string;");

  // Add indexed fields as filters
  if (schema.indexes) {
    for (const index of schema.indexes) {
      for (const fieldName of index.fields) {
        if (
          fieldName !== "id" &&
          !filterFields.some((f) => f.startsWith(fieldName))
        ) {
          const field = schema.fields.find((f) => f.name === fieldName);
          if (field) {
            const enumValues = getEnumValues(field);
            if (enumValues) {
              const unionType = enumValues.map((v) => `"${v}"`).join(" | ");
              filterFields.push(`${fieldName}?: ${unionType};`);
            } else {
              filterFields.push(`${fieldName}?: ${fieldTypeToTS(field)};`);
            }
          }
        }
      }
    }
  }

  if (filterFields.length === 0) {
    return "{}";
  }

  return `{\n    ${filterFields.join("\n    ")}\n  }`;
}

/**
 * Generate orderBy type from model schema
 */
function generateOrderBy(schema: ModelSchema): string {
  // Prefer createdAt if it exists and is indexed
  const createdAtIndexed =
    schema.indexes?.some((idx) => idx.fields.includes("createdAt")) ||
    schema.options?.timestamps;

  if (createdAtIndexed) {
    return '"createdAt"';
  }

  // Use first indexed field
  if (schema.indexes && schema.indexes.length > 0) {
    const firstIndexedField = schema.indexes[0].fields[0];
    return `"${firstIndexedField}"`;
  }

  // Default to createdAt if timestamps enabled
  if (schema.options?.timestamps) {
    return '"createdAt"';
  }

  // Fallback to first field
  if (schema.fields.length > 0) {
    return `"${schema.fields[0].name}"`;
  }

  return '"id"';
}

/**
 * Generate __result type from model schema
 */
function generateResultType(schema: ModelSchema): string {
  const resultFields: string[] = [];

  for (const field of schema.fields) {
    const tsType = fieldTypeToTS(field, "    ");
    const optional = field.rules.every((r) => r.type !== "required") ? "?" : "";
    resultFields.push(`    ${field.name}${optional}: ${tsType};`);
  }

  // Add timestamps if enabled
  if (schema.options?.timestamps) {
    if (!resultFields.some((f) => f.includes("createdAt"))) {
      resultFields.push("    createdAt?: string;");
    }
    if (!resultFields.some((f) => f.includes("updatedAt"))) {
      resultFields.push("    updatedAt?: string;");
    }
  }

  return `{\n${resultFields.join("\n")}\n  }`;
}

/**
 * Generate fields union type from model schema
 */
function generateFieldsUnion(schema: ModelSchema): string {
  const fieldNames = schema.fields.map((f) => `"${f.name}"`);

  // Add timestamps if enabled
  if (schema.options?.timestamps) {
    if (!fieldNames.includes('"createdAt"')) {
      fieldNames.push('"createdAt"');
    }
    if (!fieldNames.includes('"updatedAt"')) {
      fieldNames.push('"updatedAt"');
    }
  }

  return fieldNames.join("\n      | ");
}

/**
 * Generate LiveModels type definition for a single model
 */
function generateModelType(schema: ModelSchema): string {
  const modelName = schema.modelName;
  const fields = generateFieldsUnion(schema);
  const filters = generateFilters(schema);
  const orderBy = generateOrderBy(schema);
  const result = generateResultType(schema);

  return `  ${modelName}: {
    fields:
      | ${fields};
    filters: ${filters};
    orderBy: ${orderBy};
    maxLimit: 100;
    __result: ${result};
  };`;
}

/**
 * Generate complete LiveModels file content
 */
export function generateLiveModels(
  models: Array<{ modelName: string; schema: ModelSchema }>,
  serverId: string,
  baseUrl: string
): string {
  const modelTypes = models
    .map((m) => generateModelType(m.schema))
    .join("\n\n");

  return `/**
 * LiveModels Contract & SDK Instance
 *
 * This file is auto-generated by BE Studio CLI.
 * Do not edit manually - it will be overwritten on next push.
 *
 * Generated at: ${new Date().toISOString()}
 */

// LiveModels contract
export type LiveModels = {
${modelTypes}
};

// SDK oluştur
export const SERVER_ID = "${serverId}";
export const BASE_URL = "${baseUrl}";
`;
}
