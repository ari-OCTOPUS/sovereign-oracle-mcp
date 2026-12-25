/** Checks the arguments of a call against the tool's inputSchema. */

const TYPES = {
  string: { fits: (value) => typeof value === "string", one: "text", many: "texts" },
  number: { fits: Number.isFinite, one: "a number" },
  integer: { fits: Number.isInteger, one: "a whole number" },
  boolean: { fits: (value) => typeof value === "boolean", one: "true or false" },
  array: { fits: Array.isArray, one: "a list" },
};

function fits(schema, value) {
  const { type, enum: choices, pattern, minimum, maximum, minItems, maxItems, items } = schema;
  return (
    (!type || TYPES[type].fits(value)) &&
    (!choices || choices.includes(value)) &&
    (!pattern || new RegExp(pattern).test(value)) &&
    !(value < minimum || value > maximum) &&
    !(value.length < minItems || value.length > maxItems) &&
    (!items || value.every((item) => fits(items, item)))
  );
}

/** What a schema asks for, in words. */
function wanted({ type, enum: choices, pattern, minimum, maximum, minItems, maxItems, items }) {
  if (choices) return choices.join(" or ");
  let words = TYPES[type].one;
  if (minimum !== undefined) words += ` from ${minimum} to ${maximum}`;
  if (maxItems !== undefined) words += ` of ${minItems} to ${maxItems}`;
  if (items) words += `${maxItems === undefined ? " of" : ""} ${TYPES[items.type].many}`;
  if (pattern) words += ` of the form ${pattern}`;
  return words;
}

/**
 * Throws when the arguments don't fit. null counts as left out. The message names the argument
 * and what it should be, but never repeats what was given: that may be a credential.
 */
export function checkArguments({ properties, required = [] }, args) {
  const refuse = (reason) => {
    throw new Error(`Invalid arguments: ${reason}. Nothing was sent.`);
  };
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    refuse("they must be an object with a name for each value");
  }
  if (Object.keys(args).some((name) => !Object.hasOwn(properties, name))) {
    refuse(`this tool takes only ${Object.keys(properties).join(", ")}`);
  }
  for (const [name, schema] of Object.entries(properties)) {
    const value = args[name] ?? null;
    if (value === null) {
      if (required.includes(name)) refuse(`${name} is missing`);
    } else if (!fits(schema, value)) {
      refuse(`${name} must be ${wanted(schema)}`);
    }
  }
}
