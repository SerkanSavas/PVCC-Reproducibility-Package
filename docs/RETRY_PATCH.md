# Client retry classifier change (23 December 2026)

During the full run, the 22nd plan entry (hot_contention, seed 1, global_selective) failed twice before a transaction ID was received. Error detail: ProposalResponsePayloads do not match. Failed namespaces: bmxzxo6trb410e2ee and bmxzyrq9sc148a6fe. Exact raw logs and incomplete folders are preserved.

Original classifier: /failed to endorse/i combined with /proposal response payloads do not match|endorsement response mismatch/i.
Final classifier: /failed to (?:endorse|collect enough transaction endorsements)/i combined with /proposal\s*response\s*payloads\s+do\s+not\s+match|endorsement response mismatch/i.

The other requirements (null txid; retry < 11), 12-attempt limit and backoff were unchanged. Updated transport.js is byte-identical to the exported evidence/transport.js. Complete round 22 was rerun under a fresh namespace. First 21 completed rounds retained. Six subsequent explicit pre-order mismatches in completed rounds were recovered. Unknown-outcome errors remained fatal.

No chaincode source changes: functional digest 76cc86b6c7e3e5d12ba04f6db2e55d34b150d918166c8c1830116b7fd6119d71; benchmark digest fb0cce257c9a22e67e9a88484ec09336245d9bbdb6b8d23392e12d4d94d9cdf6 (SHA-256 over concatenated package.json, package-lock.json, index.js, core.js). Plan hash b09285ca4b44471548baa1187efbb4252e44a19379410de3792fa7c7ea001738. Both incomplete namespaces and unscoped configuration calls excluded from completed-round transaction counts. This is a completed-round analysis, not an independent-run reliability estimate.
