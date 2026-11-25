import type { AuthoringCapability, AuthoringCondition } from "./authoringApi";

type Parameter = AuthoringCapability["parameters"][number];

/** Manifest presentation rules only; never alter or repair the business draft. */
export function parameterPresentation(
  capability: AuthoringCapability,
  condition: AuthoringCondition,
  parameter: Parameter,
) {
  const read = (key: string) =>
    Object.hasOwn(condition.parameters, key)
      ? condition.parameters[key]
      : capability.parameters.find((entry) => entry.parameter_id === key)
          ?.default;
  const value = read(parameter.parameter_id);
  const active = Object.entries(parameter.active_when ?? {}).every(
    ([key, allowed]) => allowed.some((option) => option === read(key)),
  );
  let choices: unknown[] = parameter.choices;
  for (const [key, values] of Object.entries(
    parameter.choices_by_parameter ?? {},
  ))
    choices = values[String(read(key))] ?? [];
  return {
    value,
    active,
    choices,
    hidden:
      !active && JSON.stringify(value) === JSON.stringify(parameter.default),
  };
}
