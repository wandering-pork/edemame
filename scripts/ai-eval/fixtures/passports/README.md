# Passport scan fixtures

The `passport_scan` part of the model quality test needs about **10 specimen passport images**.
None are committed yet: the team adds them. Until at least one image and `expected.json` exist,
`run.ts` skips `passport_scan` and says so.

## What to add

- **Official specimen or sample passports only**: the "SPECIMEN" images governments and
  standards bodies publish (for example ICAO Doc 9303 examples, or a government's own published
  specimen page). **Never a real person's passport**, not even a colleague's with permission:
  these images are sent to AI providers that haven't been cleared yet (Legal 2).
- A mix: several countries, at least one with a non-Latin script, one photographed at an angle or
  with glare, one low resolution, one where a field is hard to read.
- JPEG, PNG or WebP, under ~4 MB each (the app's upload limit is similar).
- Check each image's licence or terms allow this use, and note the source in `expected.json`.

## `expected.json`

One entry per image, keyed by file name, with the fields the scanner returns. Dates are
`YYYY-MM-DD`, gender `Male` / `Female` / `Other`, nationality as a country name. Use `""` for a
field the specimen genuinely doesn't show.

```json
{
  "specimen-01.jpg": {
    "source": "URL or document the specimen came from",
    "firstName": "ANNA MARIA",
    "lastName": "ERIKSSON",
    "dateOfBirth": "1974-08-12",
    "nationality": "Utopia",
    "passportNumber": "L898902C3",
    "expiryDate": "2032-04-15",
    "gender": "Female"
  }
}
```

## How it's scored

Automatically, no human scoring: each of the seven fields is compared with `expected.json` after
normalising (case, surrounding spaces, repeated spaces; dates compared as given). The results CSV
gets `auto_score` = fields matched / 7 and `auto_detail` listing the fields that didn't match.
Passport answers are left out of the blind scoring sheet.
