# Vehicle data in the local auction database

The read-only D1 snapshot on 3 December 2026 contained 856 lots, including 432 vehicle lots. Of these, 351 were passenger cars or light trucks and 81 were other vehicles. One car had a clear vehicle title and no saved description. The counts below are per lot, so repeat listings count separately.

| Parsed field | Cars and light trucks (351) | Other vehicles (81) | All vehicles (432) |
| --- | ---: | ---: | ---: |
| Model or first registration year | 344 | 59 | 403 |
| Explicit model year | 25 | 15 | 40 |
| Mileage | 336 | 35 | 371 |
| Mileage with uncertain units | 7 | 0 | 7 |
| Gearbox | 347 | 24 | 371 |
| Fuel | 350 | 43 | 393 |
| Inspection or driving ban | 340 | 49 | 389 |
| Explicit driving ban | 18 | 8 | 26 |
| Key count, including zero | 343 | 56 | 399 |

The 2010 Ford Mustang defaults to a Blocket search for `Ford Mustang` from 2009 through 2011. The 2005 Mustang GT takes its year from the earlier registration, and its reading of 52,158 has an uncertain unit. The 1994 Mustang GT keeps its stated model year even though its first registration was in 1995.

## Doubtful marketplace names

The titles and defaults below were checked against their saved descriptions. These lots can benefit from entering a more specific name in the detail view.

| Kronofogden title | Default search name | What is uncertain |
| --- | --- | --- |
| Mercedes Utlandsregistrerad; Mercedes-Benz (three lots) | Mercedes-Benz | The title supplies only the make. |
| Hyundai | Hyundai | The title supplies only the make. |
| Range Rover Utlandsregistrerad | Land Rover Range Rover | No variant or year is specified. |
| Land Rover Range III 3.6; Land Rover Range Rover LG | As written | The generation and type wording may vary across listings. |
| BMW 3L | BMW 3L | The title gives an engine size or a variant shorthand. |
| BMW Barockängel, reparationsobjekt | BMW Barockängel | The title uses a nickname that covers multiple models. |
| Citroën AYB | Citroën AYB | The title gives a type code. |
| Citroen C4 Picasso 18 SX | Citroën C4 Picasso 18 SX | The `18 SX` suffix may be written differently by sellers. |
| Mercedes-Benz 204 K | Mercedes-Benz 204 K | The type code leaves the retail model designation uncertain. |
| Ford 54 B Fairlane 500 | Ford 54 B Fairlane 500 | The `54 B` code may narrow marketplace results. |
| Rambler Javelin 7179-7 | Rambler Javelin 7179-7 | The suffix may narrow marketplace results. |
| Peugeot Expert SK 1,6 HD (two lots) | Peugeot Expert SK 1.6 HD | The title abbreviates the body or engine variant. |
| GMC Van; VW Pickup; VW Skåp 2,5 | GMC Van; Volkswagen Pickup; Volkswagen Skåp 2.5 | The titles mostly describe the body style. |
| Husbil Citroen | Citroën | The title supplies the chassis make. |
| ATV Can-AM BRP; Moped Rieju | Can-Am BRP; Rieju | The titles leave the exact models unspecified. |
| Segelbåt | Segelbåt | The description starts with `TUR 84 SMP14`, whose model portion is uncertain. |
| Släpvagn Niewiadow 2026 (two lots) | Niewiadow | The trailer was first registered in 2026 and the title supplies no distinct model. |
| Rökugn på släpvagn; Timmervagn Boggie för fyrhjuling | As written | The titles describe equipment without a make or model. |

## Withdrawal evidence

The saved PlayStation 5 page for lot 117307 has a blank bid heading. The live fixture lists the same lot with a 7,000 SEK bid and time remaining. An active fixture also has a blank bid heading. The saved HTML and cached pages supply no explicit withdrawal flag, and the 15 unconfirmed rows had no locally stored thumbnail blobs. The lots remain unconfirmed. The queue migration selects 13 live closes from this snapshot for a one-time outcome check.
