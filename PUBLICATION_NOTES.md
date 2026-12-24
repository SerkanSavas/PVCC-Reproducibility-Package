# Public release preparation

The public research artifact was derived from the private final experimental package. It is a new release, not a byte-for-byte mirror of the private ZIP.

## Excluded

- Unpublished manuscript files and deliverables.
- Internal revision and literature audit documents.
- Archived legacy diagrams (including the historical figures); newly produced experimental graphics and diagrams remain.
- Duplicate original uploaded ZIP archives and their corresponding checksum list; the extracted experimental evidence is included.
- No private signing or enrollment keys, runtime identities, or local development caches are included.

## Path redactions

The following diagnostic evidence files contain replacements of machine-specific local path prefixes with neutral placeholders. Relative path suffixes, measurements, transaction records, timing values, result counts, and JSON/NDJSON structure were retained.

- `results/fabric/benchmark/full/rounds/022_hot_contention_1_global_selective.incomplete_1798020144063/ERROR.txt`
- `results/fabric/benchmark/full/rounds/022_hot_contention_1_global_selective.incomplete_1798020144063/proposals.ndjson`
- `results/fabric/benchmark/full/rounds/022_hot_contention_1_global_selective.incomplete_1798020299574/ERROR.txt`
- `results/fabric/benchmark/full/rounds/022_hot_contention_1_global_selective.incomplete_1798020299574/proposals.ndjson`
- `results/fabric/functional/01_channels.log`
- `results/fabric/functional/03_functional.log`
- `results/fabric/functional/configtx.yaml`
- `results/tlc/cross_write_early_release.log`
- `results/tlc/cross_write_event_only.log`
- `results/tlc/cross_write_no_dedup.log`
- `results/tlc/cross_write_pvcc.log`
- `results/tlc/cross_write_recovery.log`
- `results/tlc/disjoint_early_release.log`
- `results/tlc/disjoint_event_only.log`
- `results/tlc/disjoint_no_dedup.log`
- `results/tlc/disjoint_pvcc.log`
- `results/tlc/disjoint_recovery.log`
- `results/tlc/same_target_early_release.log`
- `results/tlc/same_target_event_only.log`
- `results/tlc/same_target_no_dedup.log`
- `results/tlc/same_target_pvcc.log`
- `results/tlc/same_target_recovery.log`
- `results/tlc/shared_read_early_release.log`
- `results/tlc/shared_read_event_only.log`
- `results/tlc/shared_read_no_dedup.log`
- `results/tlc/shared_read_pvcc.log`
- `results/tlc/shared_read_recovery.log`
- `results/tlc_tool.txt`

## Validation

After redaction and pruning, the existing artifact verifier passed (720 simulation runs, 4,124 safe-model states, four conditional recovery configurations, twelve weakened configurations). All 11 reference unit tests passed. The independent completed-round Fabric audit passed; its structured result matched the archived audit result. Independent full and pilot benchmark reanalysis also passed; the verification JSON, verified-round CSV, aggregate CSV and paired-difference CSV were byte-identical to the archived outputs in both cases. These checks use the recorded evidence, and are not new physical network experiments.

SHA256SUMS.txt provides SHA-256 integrity checks of the files in this public release, relative to the repository root.

## Version 1.0.2

Editorial clarification of technical documentation and artifact scope. Research code, formal models, experimental data, figures, and results remain unchanged.
