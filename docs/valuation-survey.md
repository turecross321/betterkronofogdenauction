# Offline valuation survey

On 2026-12-03, I copied the local D1 SQLite database and its write-ahead log to a temporary directory, then opened the copy read-only. I ran the Worker’s utrop, history and confidence code over all 343 active lots. The first active lot was due on 4 December. The archive contained 387 rows with a confirmed sold outcome and a positive hammer price. Unknown outcomes, unsold lots and legacy last bids were excluded.

| Source or confidence | Active lots | Result |
| --- | ---: | --- |
| Utrop | 343 | Every active lot had a positive starting price. |
| History | 0 | No active lot had three strict matches from at least two auction rounds. |
| Auctionet | 0 | Fourteen active lots passed the category and title gate. The supplied response fixture was used only to verify parsing. |
| Tradera | 0 | Lookups tested with fake responses. |
| Manual | 0 | The copied database had no manual values. |
| Low confidence | 343 | All estimates came from utrop. |
| Medium confidence | 0 | |
| High confidence | 0 | |
| Insufficient data | 0 | |

Migration `0007_valuation.sql` applied to a separate writable copy with migrations 0001–0006 already present. SQLite reported `quick_check = ok`, no foreign-key violations and 343 seeded valuation jobs.

## Twenty comparison checks

I reviewed near matches from the active feed and confirmed sold archive, plus one sold-to-sold control. The lot numbers below are local item IDs. The control demonstrates a genuine match that still falls below the sample minimum.

| Target | Sold comparison | Judgement |
| --- | --- | --- |
| 117308 PlayStation 5 | 116964 PlayStation 5 | Wrong. The active lot is a CFI-2116 Slim Digital with two controllers and a dock. The sale was a CFI-1116A. |
| 117316 PlayStation 5 | 116964 PlayStation 5 | Wrong. CFI-1216A versus CFI-1116A. The active lot is also missing the controller. |
| 117330 PlayStation 5 med tillbehör | 116956 Sony PlayStation 5 | Wrong. The bundle includes four controllers and a VR headset. The sale is a different hardware revision. |
| 117335 Sony PlayStation 5 | 116956 Sony PlayStation 5 | Wrong. CFI-1016A with three controllers versus CFI-2016 with a missing controller. |
| 117418 PlayStation 5 PRO | 116964 PlayStation 5 | Wrong. CFI-7021 Pro versus CFI-1116A. |
| 117158 Nintendo Switch | 116858 Nintendo Switch | Unverified match. The active lot identifies the HAC-001(-01) revision and lacks a charger. The sold lot gives no hardware revision. |
| 117271 NAVEE GT3-S | 116901 Elsparkcykel Navee | Unverified match. The sale identifies the brand without a matching model. Powered scooters are excluded from history. |
| 117391 Navee GT3 | 116901 Elsparkcykel Navee | Unverified match. The sold scooter lacks a confirmed GT3 model. |
| 117151 Kukurin G2 | 116754 Kukirin G2 | Plausible model match despite the spelling. Both lack a charger, but a vehicle valuation would need verified year and condition across enough sales. |
| 117390 KuKirin G2 | 116601 KuKurin G2 | Same apparent model, materially different kit. The sale lacked its charger. |
| 117390 KuKirin G2 | 116903 KuKirin G3 | Wrong. Different models. |
| 117313 Slät guldring | 116859 Guldring 18K | Wrong. 4.16 g versus 3.1 g. |
| 117207 Smyckespaket | 116521 Smyckespaket | Wrong to infer equivalence. The shared title describes a mixed jewellery lot. |
| 117211 Guldhalsband 18K | 116997 Guldhalsband Bismarck | Wrong. 38.4 g versus 20.52 g, with no confirmed matching link style. |
| 117412 Omega De Ville | 117133 Klocka märkt Omega | Wrong. The active watch is automatic with a roughly 30 mm case. The sold watch is quartz with a 23 × 29 mm case. |
| 117156 Louis Vuitton shoulder bag | 116851 Louis Vuitton bag | Wrong. Keepall 55 versus Avenue Slingbag. |
| 117156 Louis Vuitton shoulder bag | 116572 Louis Vuitton bag and wallet | Wrong. The sale included a separate wallet and the bag dimensions differ. |
| 117254 Volvo XC60 | 116667 Volvo XC60 | Unverified match. Make and model alone are insufficient for a vehicle valuation. |
| 117152 Orrefors assortment | 116834 Glasskulptur Iittala | Wrong. Mixed lot versus a single sculpture by a different maker. |
| 117095 TCL 98-inch TV | 117096 TCL 98-inch TV | Genuine control. Both descriptions identify a 98-inch C735. The two lots are from the same round and establish no valuation sample. |

Matching was tightened to check console hardware revisions and quantities found in descriptions, panel size and manufacturer model for TVs, jewellery weight, and missing essentials. Active lots with only the auctioneer’s starting estimate cannot trigger under-value alerts. The fixture confirms descending Auctionet bid amounts in the supplied sample, including ties. The parser takes the highest valid bid from sold SEK lots and excludes fees. Auctionet was exercised with the fixture and fake search responses, and Tradera remains unverified against the live API.
