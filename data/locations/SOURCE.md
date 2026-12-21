# Location data snapshot

Built 2026-12-18 by `npm run data:build-locations`.

| | Rows |
|---|---|
| States and union territories | 36 |
| Districts | 790 |
| Taluks (sub-districts) | 7,112 |
| Villages | 6,77,843 |
| PIN code places | 6,70,287 (4,771 India Post offices for PIN codes LGD lacks) |

## Sources

- **Local Government Directory (LGD)**, Ministry of Panchayati Raj, Government of India
  (https://lgdirectory.gov.in), via the daily mirror https://github.com/ramSeraph/opendata/releases/tag/lgd-latest.
  Files used: states 08Dec2026, districts 08Dec2026, subdistricts 08Dec2026, villages 08Dec2026, pincode_villages 08Dec2026, pincode_urban 08Dec2026.
- **All India Pincode Directory**, Department of Posts (https://data.gov.in), via
  https://github.com/dropdevrahul/pincodes-india. Used only for PIN codes that LGD does not list.

Both are Government of India open data, published under the Government Open Data License – India (GODL).
