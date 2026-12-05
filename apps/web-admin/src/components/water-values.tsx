'use client';

import {
  TEST_METHODS,
  validParameterValue,
  WATER_PARAMETER_KEYS,
  WATER_PARAMETERS,
  type TankParameterView,
  type TestMethod,
  type WaterParameter,
  type WaterTest,
} from '@abos/contracts';
import { EVALUATION_LABELS, EVALUATION_TEXT, formatParam, formatRange, parseParam } from '@/lib/care';
import { Field, Input, Select } from './ui';

export type ValueDraft = Partial<Record<WaterParameter, string>>;

/** The filled-in values of a draft, checked against each parameter's scale; throws when invalid. */
export function parseValues(draft: ValueDraft): { parameter: WaterParameter; value: number }[] {
  const out: { parameter: WaterParameter; value: number }[] = [];
  for (const p of WATER_PARAMETER_KEYS) {
    const v = parseParam(p, draft[p] ?? '');
    if (v === null) continue;
    const err = validParameterValue(p, v);
    if (err) throw new Error(`${err}.`);
    out.push({ parameter: p, value: v });
  }
  return out;
}

/** A method picker and one input per parameter; only the filled ones are recorded. */
export function WaterValuesInput({
  method,
  onMethod,
  values,
  onValues,
  parameters,
}: {
  method: TestMethod;
  onMethod: (m: TestMethod) => void;
  values: ValueDraft;
  onValues: (v: ValueDraft) => void;
  /** The tank's current ranges, shown as hints. */
  parameters?: TankParameterView[];
}) {
  return (
    <div className="space-y-4">
      <div className="max-w-xs">
        <Field label="Method">
          <Select value={method} onChange={(e) => onMethod(e.target.value as TestMethod)}>
            {Object.entries(TEST_METHODS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {WATER_PARAMETER_KEYS.map((p) => {
          const info = WATER_PARAMETERS[p];
          const range = parameters?.find((x) => x.parameter === p)?.range ?? null;
          return (
            <Field
              key={p}
              label={`${info.name} (${info.unit})`}
              hint={range ? `Safe range ${formatRange(p, range)}` : 'No reference range'}
            >
              <Input
                value={values[p] ?? ''}
                onChange={(e) => onValues({ ...values, [p]: e.target.value })}
                inputMode="decimal"
                placeholder={`${info.min}–${info.max}`}
              />
            </Field>
          );
        })}
      </div>
      <p className="text-xs text-ink-muted">Leave a parameter empty when it was not tested.</p>
    </div>
  );
}

/** A test's values, each coloured by how it compared with the range when recorded. */
export function TestValues({ test }: { test: WaterTest }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1">
      {test.values.map((v) => (
        <li key={v.parameter} className="text-xs">
          <span className="text-ink-muted">{WATER_PARAMETERS[v.parameter].name}:</span>{' '}
          <span
            className={`font-medium ${test.voidedAt ? 'text-ink-faint line-through' : EVALUATION_TEXT[v.evaluation]}`}
            title={`${EVALUATION_LABELS[v.evaluation]}${
              v.rangeMin !== null && v.rangeMax !== null
                ? ` (range ${formatRange(v.parameter, { min: v.rangeMin, max: v.rangeMax })})`
                : ''
            }`}
          >
            {formatParam(v.parameter, v.value)}
            {v.evaluation === 'low' && ' ↓'}
            {v.evaluation === 'high' && ' ↑'}
          </span>
        </li>
      ))}
    </ul>
  );
}
