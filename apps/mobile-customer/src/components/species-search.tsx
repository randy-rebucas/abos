import type { SpeciesSummary } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api';
import { useDebounced } from '../lib/hooks';
import { Field, Muted, Row } from './ui';

/** Search published species by common or scientific name; tapping one picks it. */
export function SpeciesSearch({
  label,
  hint,
  onPick,
  noMatch = 'No published species matches.',
}: {
  label: string;
  hint?: string;
  onPick: (s: SpeciesSummary) => void;
  noMatch?: string;
}) {
  const [search, setSearch] = useState('');
  const term = useDebounced(search.trim(), 300);
  const results = useQuery({
    queryKey: ['species', term],
    queryFn: () => api<{ items: SpeciesSummary[] }>('/me/species', { query: { q: term, limit: 8 } }),
    enabled: term.length >= 2,
  });
  return (
    <>
      <Field
        label={label}
        value={search}
        onChangeText={setSearch}
        placeholder="Search by common or scientific name"
        autoCorrect={false}
        hint={hint}
      />
      {(results.data?.items ?? []).map((s) => (
        <Row
          key={s.id}
          title={s.scientificName}
          subtitle={s.commonNames.join(', ')}
          onPress={() => {
            setSearch('');
            onPick(s);
          }}
        />
      ))}
      {term.length >= 2 && results.data?.items.length === 0 ? <Muted>{noMatch}</Muted> : null}
    </>
  );
}
