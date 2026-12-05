# Identification evaluation photos

Photos for the live identification suite (`evals/identification-live.json`). The folder starts empty: no photo is added without a licence that allows it.

## Adding a case

1. Put the photo here, for example `paracheirodon-innesi-01.jpg` (JPEG, PNG or WebP, at least 200 pixels on each side).
2. Add a case to `cases` in `evals/identification-live.json`:

```json
{
  "name": "neon tetra, side view",
  "photos": ["photos/paracheirodon-innesi-01.jpg"],
  "acceptable": ["Paracheirodon innesi"],
  "origin": null,
  "waterType": "freshwater",
  "source": "https://example.org/where-the-photo-came-from",
  "licence": "CC BY 4.0, photographer's name",
  "lookAlikes": false
}
```

- `acceptable`: every scientific name that counts as right (for example a species and its accepted synonym).
- `lookAlikes`: true when the photo is a known hard case; the report counts them separately.
- `licence` and `source` are required. Photos taken by the shop's own staff can say `"licence": "Owned by <business>, used with permission"`.

## Running

```bash
pnpm ai:evaluate identification_live --live            # needs ANTHROPIC_API_KEY; uses claude-opus-5-5
pnpm ai:evaluate identification_live --live --record   # also stores the run for the control plane
EVAL_MODEL=claude-sonnet-5-5 pnpm ai:evaluate identification_live --live
```

The run calls the real model and costs money (roughly one identification per case). With fewer cases than `minCases` it still runs but reports that the set is too small to judge the model.
