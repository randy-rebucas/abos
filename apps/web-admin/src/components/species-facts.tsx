'use client';

import { SPECIES_FACTS, type SpeciesFact, type SpeciesFields, factsWithValues } from '@abos/contracts';
import type { ReactNode } from 'react';
import { humanize } from '@/lib/format';
import { WATER_TYPES } from '@/lib/livestock';
import { Table, Td } from './ui';

type Citation = { fact: SpeciesFact; sourceTitle: string; sourceUrl: string | null; note: string | null };

const range = (r: { min: number; max: number } | null, unit: string) =>
  r ? (r.min === r.max ? `${r.min}${unit}` : `${r.min}–${r.max}${unit}`) : null;

/** The value of one fact, as text; null when unknown. */
export function factValue(f: SpeciesFields, fact: SpeciesFact): ReactNode {
  switch (fact) {
    case 'taxonomy':
      return (
        [f.order && `Order ${f.order}`, f.family && `family ${f.family}`].filter(Boolean).join(', ') || null
      );
    case 'water_type':
      return f.waterType ? WATER_TYPES[f.waterType] : null;
    case 'temperature':
      return range(f.temperature, ' °C');
    case 'ph':
      return range(f.ph, '');
    case 'hardness':
      return range(f.hardness, ' dGH');
    case 'salinity':
      return range(f.salinity, ' SG');
    case 'diet':
      return [f.diet && humanize(f.diet), f.dietNotes].filter(Boolean).join('. ') || null;
    case 'temperament':
      return f.temperament ? humanize(f.temperament) : null;
    case 'adult_size':
      return f.adultSizeCm === null ? null : `${f.adultSizeCm} cm`;
    case 'min_tank':
      return f.minTankLiters === null ? null : `${f.minTankLiters} L`;
    case 'care_level':
      return f.careLevel ? humanize(f.careLevel) : null;
    case 'group_size':
      return f.minGroupSize === null ? null : String(f.minGroupSize);
    case 'reef_safe':
      return f.reefSafe === null ? null : f.reefSafe ? 'Yes' : 'No';
    case 'compatibility':
      return f.compatibilityNotes;
    case 'legal':
      return (
        [f.citesAppendix && `CITES Appendix ${f.citesAppendix}`, f.legalNotes].filter(Boolean).join('. ') ||
        null
      );
  }
}

/** Every recorded fact with its sources. Facts without a value are listed as not recorded; nothing is filled in. */
export function SpeciesFactsTable({ fields, citations }: { fields: SpeciesFields; citations: Citation[] }) {
  const known = new Set(factsWithValues(fields));
  const facts = Object.keys(SPECIES_FACTS) as SpeciesFact[];
  return (
    <Table head={['Fact', 'Value', 'Sources']}>
      {facts.map((k) => {
        const cites = citations.filter((c) => c.fact === k);
        return (
          <tr key={k}>
            <Td className="font-medium">{SPECIES_FACTS[k]}</Td>
            <Td className="whitespace-pre-line">
              {known.has(k) ? factValue(fields, k) : <span className="text-ink-faint">Not recorded</span>}
            </Td>
            <Td className="text-xs">
              {cites.length === 0
                ? '—'
                : cites.map((c, i) => (
                    <div key={i}>
                      {c.sourceUrl ? (
                        <a
                          href={c.sourceUrl}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="text-brand-700 hover:underline"
                        >
                          {c.sourceTitle}
                        </a>
                      ) : (
                        c.sourceTitle
                      )}
                      {c.note && <span className="text-ink-muted"> · {c.note}</span>}
                    </div>
                  ))}
            </Td>
          </tr>
        );
      })}
    </Table>
  );
}
